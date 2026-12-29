import { NextResponse, connection } from "next/server";
import { eq } from "drizzle-orm";
import { db, mlModelRegistry } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { getTenantAuditModelKey, verifyAuditChain, type TamperEvidentAuditEntry } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && access.role !== "MASTER_ADMIN" && access.role !== "AUDITOR") {
    return NextResponse.json({ error: "Workspace-wide or Auditor access required to inspect tenant audit logs." }, { status: 403 });
  }

  const [row] = await db
    .select()
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, getTenantAuditModelKey(tenantId)))
    .limit(1);

  let entries: TamperEvidentAuditEntry[] = [];
  if (row?.parameters_json) {
    try {
      const parsed = JSON.parse(row.parameters_json) as { entries?: TamperEvidentAuditEntry[] };
      if (Array.isArray(parsed.entries)) entries = parsed.entries;
    } catch {
      entries = [];
    }
  }

  const integrity = verifyAuditChain(entries);
  const resourceIdFilter = (url.searchParams.get("resourceId") || "").trim();
  const resourceTypeFilter = (url.searchParams.get("resourceType") || "").trim().toUpperCase();
  const qFilter = (url.searchParams.get("q") || "").trim().toLowerCase();
  let filtered = [...entries].reverse();
  if (resourceIdFilter) {
    filtered = filtered.filter((e) => e.resourceId === resourceIdFilter);
  }
  if (resourceTypeFilter) {
    const allowed = new Set(resourceTypeFilter.split(",").map((s) => s.trim()).filter(Boolean));
    filtered = filtered.filter((e) => allowed.has((e.resourceType || "").toUpperCase()));
  }
  if (qFilter) {
    filtered = filtered.filter(
      (e) =>
        (e.summary || "").toLowerCase().includes(qFilter) ||
        JSON.stringify(e.after || {}).toLowerCase().includes(qFilter) ||
        JSON.stringify(e.before || {}).toLowerCase().includes(qFilter)
    );
  }
  return NextResponse.json({
    ok: true,
    integrity,
    totalRecorded: row?.samples_trained ?? entries.length,
    entries: filtered,
  });
}
