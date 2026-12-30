import { NextResponse, connection } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, entityShareholders, shareholdingPatternHistory } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVENTS = ["INITIAL", "ALLOTMENT", "TRANSFER_IN", "TRANSFER_OUT", "BUYBACK", "BONUS", "SPLIT", "ADJUSTMENT", "REMOVED"] as const;

const createSchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  holderName: z.string().trim().min(2).max(160),
  holderType: z.enum(["INDIVIDUAL", "PROMOTER", "BODY_CORPORATE", "LLP", "HUF", "NRI", "INSTITUTION"]).default("INDIVIDUAL"),
  folioNo: z.string().max(40).optional().default(""),
  pan: z.string().max(12).optional().default(""),
  cinLlpin: z.string().max(32).optional().default(""),
  email: z.string().max(160).optional().default(""),
  mobile: z.string().max(24).optional().default(""),
  shareClass: z.enum(["EQUITY", "PREFERENCE"]).default("EQUITY"),
  sharesHeld: z.number().min(0),
  faceValue: z.number().min(0).default(10),
  paidUpValue: z.number().min(0).optional(),
  shareholdingPct: z.number().min(0).max(100).optional().default(0),
  isPromoter: z.boolean().optional().default(false),
  effectiveFrom: z.string().max(20).optional().default(""),
  eventType: z.enum(EVENTS).optional().default("INITIAL"),
  transferRefNo: z.string().max(64).optional().default(""),
  notes: z.string().max(500).optional().default(""),
});

const patchSchema = createSchema.partial().extend({
  tenantId: z.string().uuid(),
  id: z.string().uuid(),
  changeRemarks: z.string().max(500).optional().default(""),
});

async function recalcEntityPercentages(tenantId: string, entityId: string, shareClass: string) {
  const rows = await db
    .select()
    .from(entityShareholders)
    .where(and(eq(entityShareholders.tenant_id, tenantId), eq(entityShareholders.entity_id, entityId), eq(entityShareholders.share_class, shareClass)));
  const total = rows.reduce((s, r) => s + Math.max(0, Number(r.shares_held || 0)), 0);
  if (total <= 0) return;
  for (const r of rows) {
    const pct = ((Math.max(0, Number(r.shares_held || 0)) / total) * 100).toFixed(2);
    if (pct !== r.shareholding_pct) {
      await db.update(entityShareholders).set({ shareholding_pct: pct, updated_at: new Date() }).where(eq(entityShareholders.id, r.id));
    }
  }
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const entityId = url.searchParams.get("entityId") || "";
  if (!UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  await ensureErpSchemaReady();

  const filterEnt = access.permissions.entityId || (entityId && entityId !== "ALL" && UUID_RE.test(entityId) ? entityId : "");
  const [holders, history] = await Promise.all([
    db
      .select()
      .from(entityShareholders)
      .where(filterEnt ? and(eq(entityShareholders.tenant_id, tenantId), eq(entityShareholders.entity_id, filterEnt)) : eq(entityShareholders.tenant_id, tenantId))
      .orderBy(desc(entityShareholders.shares_held)),
    db
      .select()
      .from(shareholdingPatternHistory)
      .where(filterEnt ? and(eq(shareholdingPatternHistory.tenant_id, tenantId), eq(shareholdingPatternHistory.entity_id, filterEnt)) : eq(shareholdingPatternHistory.tenant_id, tenantId))
      .orderBy(desc(shareholdingPatternHistory.created_at))
      .limit(200),
  ]);

  return NextResponse.json({ ok: true, shareholders: holders, history });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Invalid shareholder payload", issues: parsed.error.issues }, { status: 400 });
  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || (access.role !== "MASTER_ADMIN" && !access.permissions.canCreate)) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 });
  }
  await ensureErpSchemaReady();

  const effDate = d.effectiveFrom || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const paidUp = d.paidUpValue !== undefined ? d.paidUpValue : d.sharesHeld * d.faceValue;
  const [created] = await db
    .insert(entityShareholders)
    .values({
      tenant_id: d.tenantId,
      entity_id: d.entityId,
      holder_name: d.holderName,
      holder_type: d.holderType,
      folio_no: d.folioNo,
      pan: d.pan.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10),
      cin_llpin: d.cinLlpin.toUpperCase(),
      email: d.email,
      mobile: d.mobile,
      share_class: d.shareClass,
      shares_held: d.sharesHeld.toFixed(4),
      face_value: d.faceValue.toFixed(2),
      paid_up_value: paidUp.toFixed(2),
      shareholding_pct: d.shareholdingPct.toFixed(2),
      is_promoter: d.isPromoter,
      effective_from: effDate,
      notes: d.notes,
    })
    .returning();

  await recalcEntityPercentages(d.tenantId, d.entityId, d.shareClass);
  const [fresh] = await db.select().from(entityShareholders).where(eq(entityShareholders.id, created.id)).limit(1);

  await db.insert(shareholdingPatternHistory).values({
    tenant_id: d.tenantId,
    entity_id: d.entityId,
    shareholder_id: created.id,
    holder_name: created.holder_name,
    event_type: d.eventType,
    effective_date: effDate,
    prev_shares: "0",
    new_shares: d.sharesHeld.toFixed(4),
    prev_pct: "0",
    new_pct: fresh?.shareholding_pct || created.shareholding_pct,
    transfer_ref_no: d.transferRefNo,
    remarks: d.notes || "Initial shareholding entry",
    actor_email: user.email || "",
  });

  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    entityId: d.entityId,
    actorUserId: user.id,
    actorEmail: user.email || "",
    action: "SHAREHOLDER_CREATED",
    resourceType: "entity_shareholders",
    resourceId: created.id,
    summary: `Added shareholder "${created.holder_name}" (${d.sharesHeld} ${d.shareClass} shares, ${fresh?.shareholding_pct || 0}%)`,
    after: { holderName: created.holder_name, shares: d.sharesHeld, pct: fresh?.shareholding_pct, event: d.eventType },
  });

  return NextResponse.json({ ok: true, shareholder: fresh || created }, { status: 201 });
}

export async function PATCH(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Invalid update payload", issues: parsed.error.issues }, { status: 400 });
  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || (access.role !== "MASTER_ADMIN" && !access.permissions.canAlter && !access.permissions.canCreate)) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 });
  }
  await ensureErpSchemaReady();

  const [before] = await db
    .select()
    .from(entityShareholders)
    .where(and(eq(entityShareholders.id, d.id), eq(entityShareholders.tenant_id, d.tenantId)))
    .limit(1);
  if (!before) return NextResponse.json({ error: "Shareholder not found" }, { status: 404 });

  const nextShares = d.sharesHeld !== undefined ? d.sharesHeld : Number(before.shares_held || 0);
  const nextFace = d.faceValue !== undefined ? d.faceValue : Number(before.face_value || 10);
  const nextClass = d.shareClass || before.share_class;
  const patch: Partial<typeof entityShareholders.$inferInsert> = {
    updated_at: new Date(),
    shares_held: nextShares.toFixed(4),
    face_value: nextFace.toFixed(2),
    paid_up_value: (d.paidUpValue !== undefined ? d.paidUpValue : nextShares * nextFace).toFixed(2),
  };
  if (d.holderName !== undefined) patch.holder_name = d.holderName;
  if (d.holderType !== undefined) patch.holder_type = d.holderType;
  if (d.folioNo !== undefined) patch.folio_no = d.folioNo;
  if (d.pan !== undefined) patch.pan = d.pan.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
  if (d.cinLlpin !== undefined) patch.cin_llpin = d.cinLlpin.toUpperCase();
  if (d.email !== undefined) patch.email = d.email;
  if (d.mobile !== undefined) patch.mobile = d.mobile;
  if (d.shareClass !== undefined) patch.share_class = d.shareClass;
  if (d.isPromoter !== undefined) patch.is_promoter = d.isPromoter;
  if (d.effectiveFrom !== undefined) patch.effective_from = d.effectiveFrom;
  if (d.notes !== undefined) patch.notes = d.notes;

  const [updated] = await db
    .update(entityShareholders)
    .set(patch)
    .where(and(eq(entityShareholders.id, d.id), eq(entityShareholders.tenant_id, d.tenantId)))
    .returning();

  await recalcEntityPercentages(d.tenantId, before.entity_id, nextClass);
  const [fresh] = await db.select().from(entityShareholders).where(eq(entityShareholders.id, updated.id)).limit(1);

  const effDate = d.effectiveFrom || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const autoEvent =
    d.eventType && d.eventType !== "INITIAL"
      ? d.eventType
      : nextShares > Number(before.shares_held || 0)
        ? "TRANSFER_IN"
        : nextShares < Number(before.shares_held || 0)
          ? "TRANSFER_OUT"
          : "ADJUSTMENT";

  await db.insert(shareholdingPatternHistory).values({
    tenant_id: d.tenantId,
    entity_id: before.entity_id,
    shareholder_id: before.id,
    holder_name: updated.holder_name,
    event_type: autoEvent,
    effective_date: effDate,
    prev_shares: before.shares_held,
    new_shares: nextShares.toFixed(4),
    prev_pct: before.shareholding_pct,
    new_pct: fresh?.shareholding_pct || updated.shareholding_pct,
    transfer_ref_no: d.transferRefNo || "",
    remarks: d.changeRemarks || d.notes || "Shareholding pattern updated",
    actor_email: user.email || "",
  });

  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    entityId: before.entity_id,
    actorUserId: user.id,
    actorEmail: user.email || "",
    action: "SHAREHOLDING_CHANGED",
    resourceType: "entity_shareholders",
    resourceId: before.id,
    summary: `${autoEvent}: "${updated.holder_name}" ${before.shares_held} (${before.shareholding_pct}%) → ${nextShares} (${fresh?.shareholding_pct || 0}%)`,
    before: { shares: before.shares_held, pct: before.shareholding_pct },
    after: { shares: nextShares, pct: fresh?.shareholding_pct, event: autoEvent, ref: d.transferRefNo || "" },
  });

  return NextResponse.json({ ok: true, shareholder: fresh || updated });
}

export async function DELETE(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const id = url.searchParams.get("id") || "";
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(id)) return NextResponse.json({ error: "Valid tenantId & id UUID required" }, { status: 400 });
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access || (access.role !== "MASTER_ADMIN" && !access.permissions.canDelete)) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 });
  }
  await ensureErpSchemaReady();

  const [deleted] = await db
    .delete(entityShareholders)
    .where(and(eq(entityShareholders.id, id), eq(entityShareholders.tenant_id, tenantId)))
    .returning();
  if (!deleted) return NextResponse.json({ error: "Shareholder not found" }, { status: 404 });

  await recalcEntityPercentages(tenantId, deleted.entity_id, deleted.share_class);
  await db.insert(shareholdingPatternHistory).values({
    tenant_id: tenantId,
    entity_id: deleted.entity_id,
    shareholder_id: deleted.id,
    holder_name: deleted.holder_name,
    event_type: "REMOVED",
    effective_date: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
    prev_shares: deleted.shares_held,
    new_shares: "0",
    prev_pct: deleted.shareholding_pct,
    new_pct: "0",
    remarks: "Shareholder removed from register",
    actor_email: user.email || "",
  });

  await appendTamperEvidentAuditLog({
    tenantId,
    entityId: deleted.entity_id,
    actorUserId: user.id,
    actorEmail: user.email || "",
    action: "SHAREHOLDER_DELETED",
    resourceType: "entity_shareholders",
    resourceId: deleted.id,
    summary: `Removed shareholder "${deleted.holder_name}" (${deleted.shares_held} shares)`,
    before: deleted as unknown as Record<string, unknown>,
  });

  return NextResponse.json({ ok: true, deletedId: id });
}
