import { NextResponse, connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, entities, tenantMembers } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import {
  buildPresetPermissions,
  presetToRole,
  resolveMemberPermissions,
  type AccessPreset,
} from "@/lib/rbac-permissions";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const permissionsPatchSchema = z.object({
  canCreate: z.boolean().optional(),
  canPost: z.boolean().optional(),
  canAlter: z.boolean().optional(),
  canDelete: z.boolean().optional(),
  canViewConsolidated: z.boolean().optional(),
  canViewBalanceSheet: z.boolean().optional(),
  canViewPnl: z.boolean().optional(),
  canViewCashFlow: z.boolean().optional(),
  canViewGst: z.boolean().optional(),
  canViewTds: z.boolean().optional(),
  canViewAuditLog: z.boolean().optional(),
  canManageUsers: z.boolean().optional(),
});

const createUserSchema = z.object({
  tenantId: z.string().uuid(),
  email: z.string().trim().email().max(160),
  displayName: z.string().trim().min(1).max(120),
  password: z.string().min(8, "Password must be at least 8 characters").max(120),
  entityId: z.string().uuid().nullable().optional(),
  preset: z.enum(["FULL", "ENTRY_POST", "ENTRY_ONLY", "VIEW_ONLY", "CUSTOM"]).default("ENTRY_ONLY"),
  permissions: permissionsPatchSchema.optional(),
});

const updateUserSchema = z.object({
  tenantId: z.string().uuid(),
  memberId: z.string().uuid(),
  displayName: z.string().trim().min(1).max(120).optional(),
  entityId: z.string().uuid().nullable().optional(),
  preset: z.enum(["FULL", "ENTRY_POST", "ENTRY_ONLY", "VIEW_ONLY", "CUSTOM"]).optional(),
  permissions: permissionsPatchSchema.optional(),
});

async function createAuthAccountWithoutHijackingSession(params: {
  email: string;
  password: string;
  name: string;
  origin: string;
}): Promise<{ ok: boolean; userId: string | null; alreadyExists: boolean; error?: string }> {
  const baseUrl = (process.env.NEON_AUTH_BASE_URL || "").replace(/\/+$/, "");
  if (!baseUrl || baseUrl.includes("placeholder-auth.neon.tech")) {
    return {
      ok: false,
      userId: null,
      alreadyExists: false,
      error: "Auth server (NEON_AUTH_BASE_URL) not configured.",
    };
  }
  try {
    // Better Auth standard endpoint — server-to-server call NEVER overwrites the admin's browser cookies!
    const res = await fetch(`${baseUrl}/sign-up/email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: params.origin || "https://erp.easyaccountindia.tech",
      },
      body: JSON.stringify({
        email: params.email,
        password: params.password,
        name: params.name,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      user?: { id?: string };
      message?: string;
      error?: string | { message?: string };
      code?: string;
    };
    if (res.ok && json.user?.id) {
      return { ok: true, userId: json.user.id, alreadyExists: false };
    }
    const errText = String(
      (typeof json.error === "object" ? json.error?.message : json.error) ||
        json.message ||
        json.code ||
        ""
    );
    if (res.status === 422 || /already\s*exist|duplicate|registered/i.test(errText)) {
      return { ok: true, userId: null, alreadyExists: true };
    }
    return {
      ok: false,
      userId: null,
      alreadyExists: false,
      error: errText || `Auth signup failed (${res.status})`,
    };
  } catch (err) {
    return {
      ok: false,
      userId: null,
      alreadyExists: false,
      error: err instanceof Error ? err.message : "Auth server unreachable",
    };
  }
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  if (!UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await ensureErpSchemaReady();

  const rows = await db
    .select()
    .from(tenantMembers)
    .where(eq(tenantMembers.tenant_id, tenantId));

  return NextResponse.json({
    ok: true,
    ownerUserId: access.tenant.owner_user_id,
    members: rows.map((m) => ({
      id: m.id,
      userId: m.user_id,
      email: m.user_email,
      displayName: m.display_name || m.user_email.split("@")[0],
      role: m.role,
      entityId: m.entity_id,
      isOwner: Boolean(m.user_id && m.user_id === access.tenant.owner_user_id),
      createdAt: m.created_at,
      permissions: resolveMemberPermissions(m),
    })),
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const raw = await request.json().catch(() => null);
  const parsed = createUserSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid user creation details", details: parsed.error.flatten() },
      { status: 400 }
    );
  }
  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  const canManage =
    access &&
    (access.role === "MASTER_ADMIN" ||
      (access.permissions as { canManageUsers?: boolean }).canManageUsers === true);
  if (!canManage) {
    return NextResponse.json(
      { error: "Permission denied: Only Master Admin / User Manager can create login IDs." },
      { status: 403 }
    );
  }

  await ensureErpSchemaReady();

  if (d.entityId) {
    const [ent] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)))
      .limit(1);
    if (!ent) {
      return NextResponse.json({ error: "Selected company/branch not found." }, { status: 404 });
    }
  }

  const emailNorm = d.email.toLowerCase();
  const origin = request.headers.get("origin") || new URL(request.url).origin;
  const authRes = await createAuthAccountWithoutHijackingSession({
    email: emailNorm,
    password: d.password,
    name: d.displayName,
    origin,
  });

  if (!authRes.ok) {
    return NextResponse.json(
      { error: authRes.error || "Could not create login credentials", field: "email" },
      { status: 400 }
    );
  }

  const basePreset = buildPresetPermissions(d.preset as AccessPreset, d.entityId ?? null);
  const mergedPerms = {
    ...basePreset,
    ...(d.permissions ?? {}),
    preset: d.preset,
    entityId: d.entityId ?? null,
  };
  const role =
    mergedPerms.canManageUsers && mergedPerms.canDelete && mergedPerms.canPost
      ? "MASTER_ADMIN"
      : presetToRole(d.preset as AccessPreset);

  const permsJson: Record<string, unknown> = {
    canCreate: mergedPerms.canCreate,
    canPost: mergedPerms.canPost,
    canAlter: mergedPerms.canAlter,
    canDelete: mergedPerms.canDelete,
    canViewConsolidated: mergedPerms.canViewConsolidated,
    canViewBalanceSheet: mergedPerms.canViewBalanceSheet,
    canViewPnl: mergedPerms.canViewPnl,
    canViewCashFlow: mergedPerms.canViewCashFlow,
    canViewGst: mergedPerms.canViewGst,
    canViewTds: mergedPerms.canViewTds,
    canViewAuditLog: mergedPerms.canViewAuditLog,
    canManageUsers: mergedPerms.canManageUsers,
  };

  const [existing] = await db
    .select()
    .from(tenantMembers)
    .where(and(eq(tenantMembers.tenant_id, d.tenantId), eq(tenantMembers.user_email, emailNorm)))
    .limit(1);

  const [saved] = existing
    ? await db
        .update(tenantMembers)
        .set({
          user_id: authRes.userId || existing.user_id,
          display_name: d.displayName,
          entity_id: d.entityId ?? null,
          role,
          access_preset: d.preset,
          can_create_voucher: mergedPerms.canCreate,
          can_post_voucher: mergedPerms.canPost,
          can_delete_voucher: mergedPerms.canDelete,
          can_view_consolidated: mergedPerms.canViewConsolidated,
          permissions_jsonb: permsJson,
        })
        .where(eq(tenantMembers.id, existing.id))
        .returning()
    : await db
        .insert(tenantMembers)
        .values({
          tenant_id: d.tenantId,
          entity_id: d.entityId ?? null,
          user_id: authRes.userId,
          user_email: emailNorm,
          display_name: d.displayName,
          role,
          access_preset: d.preset,
          can_create_voucher: mergedPerms.canCreate,
          can_post_voucher: mergedPerms.canPost,
          can_delete_voucher: mergedPerms.canDelete,
          can_view_consolidated: mergedPerms.canViewConsolidated,
          permissions_jsonb: permsJson,
        })
        .returning();

  // NEVER log password in Edit Log!
  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    entityId: d.entityId ?? null,
    actorUserId: user.id,
    actorEmail: user.email || undefined,
    action: existing ? "USER_PERMISSIONS_UPDATED" : "USER_CREATED",
    resourceType: "USER",
    resourceId: saved.id,
    summary: `${existing ? "Updated" : "Created"} user login ${emailNorm} (${d.displayName}) — Preset: ${d.preset}, Role: ${role}${authRes.alreadyExists ? " [existing login linked]" : ""}`,
    after: {
      email: emailNorm,
      displayName: d.displayName,
      role,
      preset: d.preset,
      entityId: d.entityId ?? null,
      permissions: permsJson,
    },
  });

  return NextResponse.json(
    {
      ok: true,
      alreadyExistedInAuth: authRes.alreadyExists,
      member: {
        id: saved.id,
        email: saved.user_email,
        displayName: saved.display_name,
        role: saved.role,
        entityId: saved.entity_id,
        permissions: resolveMemberPermissions(saved),
      },
      message: authRes.alreadyExists
        ? `Existing login ID "${emailNorm}" linked & rights saved (existing password unchanged).`
        : `New login ID "${emailNorm}" created with password & rights. User can sign in immediately!`,
    },
    { status: existing ? 200 : 201 }
  );
}

export async function PATCH(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const raw = await request.json().catch(() => null);
  const parsed = updateUserSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid update payload", details: parsed.error.flatten() }, { status: 400 });
  }
  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  const canManage =
    access &&
    (access.role === "MASTER_ADMIN" ||
      (access.permissions as { canManageUsers?: boolean }).canManageUsers === true);
  if (!canManage) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 });
  }

  await ensureErpSchemaReady();

  const [existing] = await db
    .select()
    .from(tenantMembers)
    .where(and(eq(tenantMembers.id, d.memberId), eq(tenantMembers.tenant_id, d.tenantId)))
    .limit(1);
  if (!existing) return NextResponse.json({ error: "User member not found" }, { status: 404 });
  if (existing.user_id && existing.user_id === access.tenant.owner_user_id) {
    return NextResponse.json({ error: "Primary owner permissions cannot be downgraded." }, { status: 400 });
  }

  const prevPerms = resolveMemberPermissions(existing);
  const nextPreset = (d.preset || prevPerms.preset) as AccessPreset;
  const nextBase = d.preset && d.preset !== "CUSTOM"
    ? buildPresetPermissions(d.preset, d.entityId !== undefined ? d.entityId : existing.entity_id)
    : prevPerms;
  const merged = {
    ...nextBase,
    ...(d.permissions ?? {}),
    preset: nextPreset,
    entityId: d.entityId !== undefined ? d.entityId : existing.entity_id,
  };
  const nextRole =
    merged.canManageUsers && merged.canDelete && merged.canPost
      ? "MASTER_ADMIN"
      : presetToRole(nextPreset);
  const permsJson: Record<string, unknown> = {
    canCreate: merged.canCreate,
    canPost: merged.canPost,
    canAlter: merged.canAlter,
    canDelete: merged.canDelete,
    canViewConsolidated: merged.canViewConsolidated,
    canViewBalanceSheet: merged.canViewBalanceSheet,
    canViewPnl: merged.canViewPnl,
    canViewCashFlow: merged.canViewCashFlow,
    canViewGst: merged.canViewGst,
    canViewTds: merged.canViewTds,
    canViewAuditLog: merged.canViewAuditLog,
    canManageUsers: merged.canManageUsers,
  };

  const [updated] = await db
    .update(tenantMembers)
    .set({
      display_name: d.displayName ?? existing.display_name,
      entity_id: merged.entityId,
      role: nextRole,
      access_preset: nextPreset,
      can_create_voucher: merged.canCreate,
      can_post_voucher: merged.canPost,
      can_delete_voucher: merged.canDelete,
      can_view_consolidated: merged.canViewConsolidated,
      permissions_jsonb: permsJson,
    })
    .where(eq(tenantMembers.id, existing.id))
    .returning();

  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    entityId: merged.entityId,
    actorUserId: user.id,
    actorEmail: user.email || undefined,
    action: "USER_PERMISSIONS_UPDATED",
    resourceType: "USER",
    resourceId: updated.id,
    summary: `Updated rights for ${updated.user_email} (${nextPreset} / ${nextRole})`,
    before: { role: existing.role, preset: existing.access_preset, permissions: existing.permissions_jsonb },
    after: { role: nextRole, preset: nextPreset, permissions: permsJson },
  });

  return NextResponse.json({
    ok: true,
    member: {
      id: updated.id,
      email: updated.user_email,
      displayName: updated.display_name,
      role: updated.role,
      entityId: updated.entity_id,
      permissions: resolveMemberPermissions(updated),
    },
  });
}

export async function DELETE(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const memberId = url.searchParams.get("memberId") || "";
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(memberId)) {
    return NextResponse.json({ error: "Valid tenantId & memberId UUIDs required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  const canManage =
    access &&
    (access.role === "MASTER_ADMIN" ||
      (access.permissions as { canManageUsers?: boolean }).canManageUsers === true);
  if (!canManage) return NextResponse.json({ error: "Permission denied" }, { status: 403 });

  const [target] = await db
    .select()
    .from(tenantMembers)
    .where(and(eq(tenantMembers.id, memberId), eq(tenantMembers.tenant_id, tenantId)))
    .limit(1);
  if (!target) return NextResponse.json({ error: "Member not found" }, { status: 404 });
  if (target.user_id && target.user_id === access.tenant.owner_user_id) {
    return NextResponse.json({ error: "Primary owner access cannot be revoked." }, { status: 400 });
  }

  await db.delete(tenantMembers).where(eq(tenantMembers.id, target.id));
  await appendTamperEvidentAuditLog({
    tenantId,
    entityId: target.entity_id,
    actorUserId: user.id,
    actorEmail: user.email || undefined,
    action: "USER_REVOKED",
    resourceType: "USER",
    resourceId: target.id,
    summary: `Revoked access for ${target.user_email} (${target.role})`,
    before: { email: target.user_email, role: target.role, preset: target.access_preset, permissions: target.permissions_jsonb },
    after: null,
  });

  return NextResponse.json({ ok: true });
}
