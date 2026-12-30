import { NextResponse, connection } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, keyManagerialPersons } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const kmpCreateSchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid().nullable().optional(),
  fullName: z.string().trim().min(2).max(160),
  designation: z.string().trim().min(2).max(80).default("Director"),
  dinDpin: z.string().trim().max(12).optional().default(""),
  pan: z.string().trim().max(12).optional().default(""),
  email: z.string().trim().max(160).optional().default(""),
  mobile: z.string().trim().max(24).optional().default(""),
  dateOfAppointment: z.string().max(20).optional().default(""),
  dateOfCessation: z.string().max(20).optional().default(""),
  dscExpiryDate: z.string().max(20).optional().default(""),
  dir3KycStatus: z.enum(["PENDING", "FILED", "DEACTIVATED", "NOT_APPLICABLE"]).optional().default("PENDING"),
  dir3KycFy: z.string().max(20).optional().default(""),
  mcaProfileStatus: z.enum(["ACTIVE", "DISQUALIFIED", "RESIGNED", "RETIRED"]).optional().default("ACTIVE"),
  shareholdingPct: z.number().min(0).max(100).optional().default(0),
  isAuthorizedSignatory: z.boolean().optional().default(false),
  isRelatedParty: z.boolean().optional().default(true),
  address: z.string().max(500).optional().default(""),
  notes: z.string().max(1000).optional().default(""),
});

const kmpPatchSchema = kmpCreateSchema.partial().extend({
  tenantId: z.string().uuid(),
  id: z.string().uuid(),
});

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const entityId = url.searchParams.get("entityId") || "";
  if (!UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  await ensureErpSchemaReady();

  const branchEntityId = access.permissions.entityId;
  const filterEnt = branchEntityId || (entityId && entityId !== "ALL" && UUID_RE.test(entityId) ? entityId : "");

  const rows = await db
    .select()
    .from(keyManagerialPersons)
    .where(
      filterEnt
        ? and(eq(keyManagerialPersons.tenant_id, tenantId), eq(keyManagerialPersons.entity_id, filterEnt))
        : eq(keyManagerialPersons.tenant_id, tenantId)
    )
    .orderBy(desc(keyManagerialPersons.created_at));

  return NextResponse.json({ ok: true, records: rows });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = kmpCreateSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid KMP details", issues: parsed.error.issues }, { status: 400 });
  }
  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || (!access.permissions.canCreate && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 });
  }
  if (access.permissions.entityId && d.entityId && d.entityId !== access.permissions.entityId) {
    return NextResponse.json({ error: "RBAC: restricted to another branch/company." }, { status: 403 });
  }
  const cleanDin = d.dinDpin.replace(/\D/g, "").slice(0, 8);
  const cleanPan = d.pan.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
  if (cleanDin && cleanDin.length !== 8) {
    return NextResponse.json({ error: "DIN / DPIN must be exactly 8 digits." }, { status: 400 });
  }
  if (cleanPan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(cleanPan)) {
    return NextResponse.json({ error: "Invalid PAN format (expected e.g. ABCDE1234F)." }, { status: 400 });
  }
  await ensureErpSchemaReady();

  const [created] = await db
    .insert(keyManagerialPersons)
    .values({
      tenant_id: d.tenantId,
      entity_id: d.entityId || access.permissions.entityId || null,
      full_name: d.fullName,
      designation: d.designation,
      din_dpin: cleanDin,
      pan: cleanPan,
      email: d.email,
      mobile: d.mobile,
      date_of_appointment: d.dateOfAppointment,
      date_of_cessation: d.dateOfCessation,
      dsc_expiry_date: d.dscExpiryDate,
      dir3_kyc_status: d.dir3KycStatus,
      dir3_kyc_fy: d.dir3KycFy,
      mca_profile_status: d.mcaProfileStatus,
      shareholding_pct: d.shareholdingPct.toFixed(2),
      is_authorized_signatory: d.isAuthorizedSignatory,
      is_related_party: d.isRelatedParty,
      address: d.address,
      notes: d.notes,
    })
    .returning();

  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    entityId: created.entity_id,
    actorUserId: user.id,
    actorEmail: user.email || "",
    action: "KMP_CREATED",
    resourceType: "key_managerial_persons",
    resourceId: created.id,
    summary: `Added KMP "${created.full_name}" (${created.designation}${created.din_dpin ? `, DIN: ${created.din_dpin}` : ""})`,
    after: { fullName: created.full_name, designation: created.designation, din: created.din_dpin, pan: created.pan, kyc: created.dir3_kyc_status },
  });

  return NextResponse.json({ ok: true, record: created }, { status: 201 });
}

export async function PATCH(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = kmpPatchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid KMP update payload", issues: parsed.error.issues }, { status: 400 });
  }
  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || (access.role !== "MASTER_ADMIN" && !access.permissions.canAlter && !access.permissions.canCreate)) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 });
  }
  await ensureErpSchemaReady();

  const [before] = await db
    .select()
    .from(keyManagerialPersons)
    .where(and(eq(keyManagerialPersons.id, d.id), eq(keyManagerialPersons.tenant_id, d.tenantId)))
    .limit(1);
  if (!before) return NextResponse.json({ error: "KMP record not found" }, { status: 404 });

  const patch: Partial<typeof keyManagerialPersons.$inferInsert> = { updated_at: new Date() };
  if (d.entityId !== undefined) patch.entity_id = d.entityId;
  if (d.fullName !== undefined) patch.full_name = d.fullName;
  if (d.designation !== undefined) patch.designation = d.designation;
  if (d.dinDpin !== undefined) patch.din_dpin = d.dinDpin.replace(/\D/g, "").slice(0, 8);
  if (d.pan !== undefined) patch.pan = d.pan.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
  if (d.email !== undefined) patch.email = d.email;
  if (d.mobile !== undefined) patch.mobile = d.mobile;
  if (d.dateOfAppointment !== undefined) patch.date_of_appointment = d.dateOfAppointment;
  if (d.dateOfCessation !== undefined) patch.date_of_cessation = d.dateOfCessation;
  if (d.dscExpiryDate !== undefined) patch.dsc_expiry_date = d.dscExpiryDate;
  if (d.dir3KycStatus !== undefined) patch.dir3_kyc_status = d.dir3KycStatus;
  if (d.dir3KycFy !== undefined) patch.dir3_kyc_fy = d.dir3KycFy;
  if (d.mcaProfileStatus !== undefined) patch.mca_profile_status = d.mcaProfileStatus;
  if (d.shareholdingPct !== undefined) patch.shareholding_pct = d.shareholdingPct.toFixed(2);
  if (d.isAuthorizedSignatory !== undefined) patch.is_authorized_signatory = d.isAuthorizedSignatory;
  if (d.isRelatedParty !== undefined) patch.is_related_party = d.isRelatedParty;
  if (d.address !== undefined) patch.address = d.address;
  if (d.notes !== undefined) patch.notes = d.notes;

  const [updated] = await db
    .update(keyManagerialPersons)
    .set(patch)
    .where(and(eq(keyManagerialPersons.id, d.id), eq(keyManagerialPersons.tenant_id, d.tenantId)))
    .returning();

  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    entityId: updated.entity_id,
    actorUserId: user.id,
    actorEmail: user.email || "",
    action: "KMP_UPDATED",
    resourceType: "key_managerial_persons",
    resourceId: updated.id,
    summary: `Updated KMP "${updated.full_name}" (DIN: ${updated.din_dpin || "—"}, KYC: ${updated.dir3_kyc_status})`,
    before: { designation: before.designation, din: before.din_dpin, kyc: before.dir3_kyc_status, status: before.mca_profile_status },
    after: { designation: updated.designation, din: updated.din_dpin, kyc: updated.dir3_kyc_status, status: updated.mca_profile_status },
  });

  return NextResponse.json({ ok: true, record: updated });
}

export async function DELETE(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const id = url.searchParams.get("id") || "";
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(id)) {
    return NextResponse.json({ error: "Valid tenantId & id UUID required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access || (access.role !== "MASTER_ADMIN" && !access.permissions.canDelete)) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 });
  }
  await ensureErpSchemaReady();

  const [deleted] = await db
    .delete(keyManagerialPersons)
    .where(and(eq(keyManagerialPersons.id, id), eq(keyManagerialPersons.tenant_id, tenantId)))
    .returning();
  if (!deleted) return NextResponse.json({ error: "KMP record not found" }, { status: 404 });

  await appendTamperEvidentAuditLog({
    tenantId,
    entityId: deleted.entity_id,
    actorUserId: user.id,
    actorEmail: user.email || "",
    action: "KMP_DELETED",
    resourceType: "key_managerial_persons",
    resourceId: deleted.id,
    summary: `Deleted KMP "${deleted.full_name}" (DIN: ${deleted.din_dpin || "—"})`,
    before: deleted as unknown as Record<string, unknown>,
  });

  return NextResponse.json({ ok: true, deletedId: id });
}
