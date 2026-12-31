import { NextResponse, connection } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, entities, entityGstRegistrations } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { extractPanFromGstin, verifyGstinChecksum } from "@/lib/gstin-utils";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const regSchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  label: z.string().min(1).max(80).default("State Registration"),
  stateName: z.string().min(2).max(60),
  stateCode: z.string().min(2).max(4),
  addressType: z.string().max(40).default("Primary"),
  registrationType: z.enum(["Regular", "Composition", "Regular - SEZ"]).default("Regular"),
  assesseeOtherTerritory: z.boolean().default(false),
  gstin: z.string().min(15).max(15),
  periodicityGstr1: z.enum(["Monthly", "Quarterly"]).default("Monthly"),
  gstUsername: z.string().max(80).default(""),
  filingMode: z.enum(["EVC", "DSC"]).default("EVC"),
  einvoiceApplicable: z.boolean().default(false),
  ewayApplicable: z.boolean().default(true),
  ewayApplicableFrom: z
    .string()
    .max(20)
    .default(() => {
      const d = new Date(Date.now() + 330 * 60_000);
      return `${d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1}-04-01`;
    }),
  ewayIntrastate: z.boolean().default(true),
  ewayThresholdLimit: z.number().min(0).max(10_000_000).default(50000),
  ewayDispatchFrom: z.string().max(60).default("Primary"),
  hsnMinLength: z.union([z.literal(4), z.literal(6)]).default(4),
  isPrimary: z.boolean().default(false),
  status: z.enum(["Active", "Inactive", "Cancelled"]).default("Active"),
});

const patchSchema = regSchema.partial().extend({
  id: z.string().uuid().optional(),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  action: z.enum(["update_registration", "update_pan_cin"]).default("update_registration"),
  panNumber: z.string().max(20).optional(),
  cinNumber: z.string().max(30).optional(),
});

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const entityId = url.searchParams.get("entityId");
  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && entityId && entityId !== "ALL" && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }
  const scopedEntId = access.permissions.entityId || (entityId && entityId !== "ALL" ? entityId : null);

  await ensureErpSchemaReady();

  const conditions = [eq(entityGstRegistrations.tenant_id, tenantId)];
  if (scopedEntId) {
    conditions.push(eq(entityGstRegistrations.entity_id, scopedEntId));
  }

  const rows = await db
    .select()
    .from(entityGstRegistrations)
    .where(and(...conditions))
    .orderBy(asc(entityGstRegistrations.state_code), asc(entityGstRegistrations.created_at));

  return NextResponse.json({ ok: true, registrations: rows });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = regSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;
  const gstin = d.gstin.trim().toUpperCase();
  if (!verifyGstinChecksum(gstin)) {
    return NextResponse.json({ error: "Invalid 15-character GSTIN format/checksum." }, { status: 400 });
  }

  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || access.role !== "MASTER_ADMIN") {
    return NextResponse.json({ error: "RBAC: Only Main User (Master Admin) can manage company GST registrations." }, { status: 403 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== d.entityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  await ensureErpSchemaReady();

  const [entity] = await db
    .select()
    .from(entities)
    .where(and(eq(entities.tenant_id, d.tenantId), eq(entities.id, d.entityId)))
    .limit(1);
  if (!entity) return NextResponse.json({ error: "Company not found" }, { status: 404 });

  const created = await db.transaction(async (tx) => {
    if (d.isPrimary) {
      await tx
        .update(entityGstRegistrations)
        .set({ is_primary: false })
        .where(
          and(
            eq(entityGstRegistrations.tenant_id, d.tenantId),
            eq(entityGstRegistrations.entity_id, d.entityId)
          )
        );
    }

    const [row] = await tx
      .insert(entityGstRegistrations)
      .values({
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        label: d.label.trim(),
        state_name: d.stateName.trim(),
        state_code: d.stateCode.trim().padStart(2, "0"),
        address_type: d.addressType.trim(),
        registration_type: d.registrationType,
        assessee_other_territory: d.assesseeOtherTerritory,
        gstin,
        periodicity_gstr1: d.periodicityGstr1,
        gst_username: d.gstUsername.trim(),
        filing_mode: d.filingMode,
        einvoice_applicable: d.einvoiceApplicable,
        eway_applicable: d.ewayApplicable,
        eway_applicable_from: d.ewayApplicableFrom,
        eway_intrastate: d.ewayIntrastate,
        eway_threshold_limit: d.ewayThresholdLimit.toFixed(2),
        eway_dispatch_from: d.ewayDispatchFrom.trim(),
        hsn_min_length: d.hsnMinLength,
        is_primary: d.isPrimary,
        status: d.status,
      })
      .returning();

    if (d.isPrimary || !entity.gstin) {
      const derivedPan = entity.pan_number || extractPanFromGstin(gstin) || "";
      await tx
        .update(entities)
        .set({
          is_gst_registered: true,
          gstin,
          state_code: d.stateCode.trim().padStart(2, "0"),
          pan_number: derivedPan,
        })
        .where(and(eq(entities.tenant_id, d.tenantId), eq(entities.id, d.entityId)));
    }
    return row;
  });

  return NextResponse.json({ ok: true, registration: created }, { status: 201 });
}

export async function PATCH(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || access.role !== "MASTER_ADMIN") {
    return NextResponse.json({ error: "RBAC: Only Main User (Master Admin) can manage company GST registrations." }, { status: 403 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== d.entityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  await ensureErpSchemaReady();

  if (d.action === "update_pan_cin") {
    const [updatedEntity] = await db
      .update(entities)
      .set({
        pan_number: (d.panNumber ?? "").trim().toUpperCase(),
        cin_number: (d.cinNumber ?? "").trim().toUpperCase(),
      })
      .where(and(eq(entities.tenant_id, d.tenantId), eq(entities.id, d.entityId)))
      .returning();
    if (!updatedEntity) return NextResponse.json({ error: "Company not found" }, { status: 404 });
    return NextResponse.json({ ok: true, entity: updatedEntity });
  }

  if (!d.id) return NextResponse.json({ error: "Registration id required" }, { status: 400 });

  const patchValues: Partial<typeof entityGstRegistrations.$inferInsert> = {
    updated_at: new Date(),
  };
  if (d.label !== undefined) patchValues.label = d.label.trim();
  if (d.stateName !== undefined) patchValues.state_name = d.stateName.trim();
  if (d.stateCode !== undefined) patchValues.state_code = d.stateCode.trim().padStart(2, "0");
  if (d.addressType !== undefined) patchValues.address_type = d.addressType.trim();
  if (d.registrationType !== undefined) patchValues.registration_type = d.registrationType;
  if (d.assesseeOtherTerritory !== undefined) patchValues.assessee_other_territory = d.assesseeOtherTerritory;
  if (d.gstin !== undefined) {
    const clean = d.gstin.trim().toUpperCase();
    if (!verifyGstinChecksum(clean)) {
      return NextResponse.json({ error: "Invalid GSTIN format/checksum." }, { status: 400 });
    }
    patchValues.gstin = clean;
  }
  if (d.periodicityGstr1 !== undefined) patchValues.periodicity_gstr1 = d.periodicityGstr1;
  if (d.gstUsername !== undefined) patchValues.gst_username = d.gstUsername.trim();
  if (d.filingMode !== undefined) patchValues.filing_mode = d.filingMode;
  if (d.einvoiceApplicable !== undefined) patchValues.einvoice_applicable = d.einvoiceApplicable;
  if (d.ewayApplicable !== undefined) patchValues.eway_applicable = d.ewayApplicable;
  if (d.ewayApplicableFrom !== undefined) patchValues.eway_applicable_from = d.ewayApplicableFrom;
  if (d.ewayIntrastate !== undefined) patchValues.eway_intrastate = d.ewayIntrastate;
  if (d.ewayThresholdLimit !== undefined) patchValues.eway_threshold_limit = d.ewayThresholdLimit.toFixed(2);
  if (d.ewayDispatchFrom !== undefined) patchValues.eway_dispatch_from = d.ewayDispatchFrom.trim();
  if (d.hsnMinLength !== undefined) patchValues.hsn_min_length = d.hsnMinLength;
  if (d.isPrimary !== undefined) patchValues.is_primary = d.isPrimary;
  if (d.status !== undefined) patchValues.status = d.status;

  const updated = await db.transaction(async (tx) => {
    if (d.isPrimary) {
      await tx
        .update(entityGstRegistrations)
        .set({ is_primary: false })
        .where(
          and(
            eq(entityGstRegistrations.tenant_id, d.tenantId),
            eq(entityGstRegistrations.entity_id, d.entityId)
          )
        );
    }
    const [row] = await tx
      .update(entityGstRegistrations)
      .set(patchValues)
      .where(
        and(
          eq(entityGstRegistrations.tenant_id, d.tenantId),
          eq(entityGstRegistrations.entity_id, d.entityId),
          eq(entityGstRegistrations.id, d.id!)
        )
      )
      .returning();
    if (row && (d.isPrimary || row.is_primary)) {
      await tx
        .update(entities)
        .set({
          is_gst_registered: true,
          gstin: row.gstin,
          state_code: row.state_code,
        })
        .where(and(eq(entities.tenant_id, d.tenantId), eq(entities.id, d.entityId)));
    }
    return row;
  });

  if (!updated) return NextResponse.json({ error: "Registration not found" }, { status: 404 });
  return NextResponse.json({ ok: true, registration: updated });
}

export async function DELETE(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const id = url.searchParams.get("id");
  if (!tenantId || !UUID_RE.test(tenantId) || !id || !UUID_RE.test(id)) {
    return NextResponse.json({ error: "Valid tenantId and id UUIDs required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access || access.role !== "MASTER_ADMIN") {
    return NextResponse.json({ error: "RBAC: Only Main User (Master Admin) can delete company GST registrations." }, { status: 403 });
  }

  await ensureErpSchemaReady();
  await db
    .delete(entityGstRegistrations)
    .where(
      and(
        eq(entityGstRegistrations.tenant_id, tenantId),
        eq(entityGstRegistrations.id, id),
        ...(access.permissions.entityId
          ? [eq(entityGstRegistrations.entity_id, access.permissions.entityId)]
          : [])
      )
    );

  return NextResponse.json({ ok: true });
}
