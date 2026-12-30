import { NextResponse, connection } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db, erpAuditEditLog, mlModelRegistry } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { getTenantAuditModelKey, verifyAuditChain, type TamperEvidentAuditEntry } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId || !UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const perms = access.permissions as { canViewAuditLog?: boolean; entityId?: string | null };
  if (perms.canViewAuditLog === false && access.role !== "MASTER_ADMIN" && access.role !== "AUDITOR") {
    return NextResponse.json(
      { error: "Access Denied: Edit Log / Deletion History permission is disabled for your user account." },
      { status: 403 }
    );
  }

  await ensureErpSchemaReady();

  const resourceIdFilter = (url.searchParams.get("resourceId") || "").trim();
  const resourceTypeFilter = (url.searchParams.get("resourceType") || "").trim().toUpperCase();
  const actionFilter = (url.searchParams.get("action") || "").trim().toUpperCase();
  const deletedOnly = url.searchParams.get("deletedOnly") === "true";
  const qFilter = (url.searchParams.get("q") || "").trim().toLowerCase();
  const limit = Math.min(500, Math.max(20, Number(url.searchParams.get("limit") || "250") || 250));

  // 1. Read permanent append-only PostgreSQL table (unlimited history, FULL deleted snapshots!)
  let permEntries: TamperEvidentAuditEntry[] = [];
  try {
    const conds = [eq(erpAuditEditLog.tenant_id, tenantId)];
    if (access.permissions.entityId && access.role !== "MASTER_ADMIN" && access.role !== "AUDITOR") {
      conds.push(eq(erpAuditEditLog.entity_id, access.permissions.entityId));
    }
    if (deletedOnly) conds.push(eq(erpAuditEditLog.action, "VOUCHER_DELETED"));
    else if (actionFilter) conds.push(eq(erpAuditEditLog.action, actionFilter));
    if (resourceIdFilter) conds.push(eq(erpAuditEditLog.resource_id, resourceIdFilter));

    const permRows = await db
      .select()
      .from(erpAuditEditLog)
      .where(and(...conds))
      .orderBy(desc(erpAuditEditLog.created_at))
      .limit(limit);

    permEntries = permRows.map((r) => ({
      seq: r.seq,
      timestamp: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
      actorUserId: r.actor_user_id,
      actorEmail: r.actor_email || undefined,
      action: r.action,
      resourceType: r.resource_type,
      resourceId: r.resource_id,
      summary: r.summary,
      before: r.before_jsonb ?? null,
      after: r.after_jsonb ?? null,
      prevHash: r.prev_hash,
      hash: r.entry_hash,
    }));
  } catch {
    permEntries = [];
  }

  // 2. Also read legacy hash chain window in ml_model_registry for chain verification & pre-upgrade rows
  const [row] = await db
    .select()
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, getTenantAuditModelKey(tenantId)))
    .limit(1);

  let legacyEntries: TamperEvidentAuditEntry[] = [];
  if (row?.parameters_json) {
    try {
      const parsed = JSON.parse(row.parameters_json) as { entries?: TamperEvidentAuditEntry[] };
      if (Array.isArray(parsed.entries)) legacyEntries = parsed.entries;
    } catch {
      legacyEntries = [];
    }
  }
  const integrity = verifyAuditChain(legacyEntries);

  // Merge without duplicates (prefer permanent row because it has full deleted snapshots!)
  const seenHashes = new Set(permEntries.map((e) => e.hash).filter(Boolean));
  const merged = [...permEntries];
  for (const le of [...legacyEntries].reverse()) {
    if (le.hash && seenHashes.has(le.hash)) continue;
    merged.push(le);
  }

  let filtered = merged;
  if (deletedOnly) filtered = filtered.filter((e) => e.action === "VOUCHER_DELETED");
  else if (actionFilter) filtered = filtered.filter((e) => (e.action || "").toUpperCase() === actionFilter);
  if (resourceIdFilter) filtered = filtered.filter((e) => e.resourceId === resourceIdFilter);
  if (resourceTypeFilter) {
    const allowed = new Set(resourceTypeFilter.split(",").map((s) => s.trim()).filter(Boolean));
    filtered = filtered.filter((e) => allowed.has((e.resourceType || "").toUpperCase()));
  }
  if (qFilter) {
    filtered = filtered.filter(
      (e) =>
        (e.summary || "").toLowerCase().includes(qFilter) ||
        (e.actorEmail || "").toLowerCase().includes(qFilter) ||
        (e.action || "").toLowerCase().includes(qFilter) ||
        JSON.stringify(e.after || {}).toLowerCase().includes(qFilter) ||
        JSON.stringify(e.before || {}).toLowerCase().includes(qFilter)
    );
  }

  const deletedCount = merged.filter((e) => e.action === "VOUCHER_DELETED").length;
  const alteredCount = merged.filter((e) => e.action === "VOUCHER_ALTERED").length;

  return NextResponse.json({
    ok: true,
    integrity,
    permanentStorageActive: true,
    totalRecorded: Math.max(row?.samples_trained ?? 0, merged.length),
    deletedCount,
    alteredCount,
    entries: filtered.slice(0, limit),
  });
}
