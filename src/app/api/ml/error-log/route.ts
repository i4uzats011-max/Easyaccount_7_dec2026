import { NextResponse, connection } from "next/server";
import { eq, or } from "drizzle-orm";
import { db, tenantMembers, tenants } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import {
  getSystemErrorLogReport,
  logSystemErrorSafe,
  resolveSystemErrorAndLearn,
  trainErrorLogMlModel,
} from "@/lib/system-error-log";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function resolveFallbackTenantId(userId: string, email?: string | null): Promise<string | null> {
  const [owned] = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.owner_user_id, userId))
    .limit(1);
  if (owned?.id) return owned.id;

  const [member] = await db
    .select({ tenant_id: tenantMembers.tenant_id })
    .from(tenantMembers)
    .where(
      email
        ? or(eq(tenantMembers.user_id, userId), eq(tenantMembers.user_email, email))
        : eq(tenantMembers.user_id, userId)
    )
    .limit(1);
  return member?.tenant_id ?? null;
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await ensureErpSchemaReady();
  const url = new URL(request.url);
  const rawTenant = url.searchParams.get("tenantId") || "";
  let tenantId: string | null = null;
  if (rawTenant) {
    if (!UUID_RE.test(rawTenant)) {
      return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
    }
    const access = await ensureTenantAccess(rawTenant, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    tenantId = rawTenant;
  } else {
    tenantId = await resolveFallbackTenantId(user.id, user.email);
  }

  const report = await getSystemErrorLogReport(tenantId);
  return NextResponse.json({ ok: true, tenantId, ...report });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });

  await ensureErpSchemaReady();
  const action = typeof body.action === "string" ? body.action.toLowerCase() : "log";
  const rawTenant = typeof body.tenantId === "string" ? body.tenantId : "";

  let tenantId: string | null = null;
  let canMutate = false;
  if (rawTenant && UUID_RE.test(rawTenant)) {
    const access = await ensureTenantAccess(rawTenant, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    tenantId = rawTenant;
    canMutate = Boolean(access.permissions.canPost || access.role === "MASTER_ADMIN");
  } else if (action === "log") {
    tenantId = await resolveFallbackTenantId(user.id, user.email);
    canMutate = true;
  } else {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  if (action === "learn") {
    if (!canMutate) {
      return NextResponse.json(
        { error: "RBAC: posting/admin permission required to train Error Log ML model" },
        { status: 403 }
      );
    }
    const trained = await trainErrorLogMlModel(tenantId);
    const full = await getSystemErrorLogReport(tenantId);
    return NextResponse.json({
      ok: true,
      trained: true,
      learnedModel: trained.learnedModel,
      entries: trained.entries,
      summary: full.summary,
    });
  }

  if (action === "resolve") {
    if (!canMutate) {
      return NextResponse.json(
        { error: "RBAC: posting/admin permission required to resolve errors" },
        { status: 403 }
      );
    }
    const fingerprint = typeof body.fingerprint === "string" ? body.fingerprint.trim() : "";
    if (!fingerprint || !/^err_[0-9a-f]{8}$/i.test(fingerprint)) {
      return NextResponse.json({ error: "Valid error fingerprint required" }, { status: 400 });
    }
    const resolutionNote = typeof body.resolutionNote === "string" ? body.resolutionNote : "";
    const out = await resolveSystemErrorAndLearn({ tenantId, fingerprint, resolutionNote });
    if (!out.found) return NextResponse.json({ error: "Error fingerprint not found" }, { status: 404 });
    const full = await getSystemErrorLogReport(tenantId);
    return NextResponse.json({
      ok: true,
      resolved: true,
      learnedModel: out.learnedModel,
      entries: out.entries,
      summary: full.summary,
    });
  }

  const source = typeof body.source === "string" ? body.source : "ui:runtime";
  const message = typeof body.message === "string" ? body.message : "";
  if (!message.trim()) {
    return NextResponse.json({ error: "Error message is required" }, { status: 400 });
  }
  const logged = await logSystemErrorSafe({
    tenantId,
    source,
    message,
    httpStatus: typeof body.httpStatus === "number" ? body.httpStatus : undefined,
    errorCode: typeof body.errorCode === "string" ? body.errorCode : undefined,
    context: body.context,
  });

  return NextResponse.json({
    ok: Boolean(logged),
    entry: logged?.entry ?? null,
    deduplicated: logged?.deduplicated ?? false,
  });
}
