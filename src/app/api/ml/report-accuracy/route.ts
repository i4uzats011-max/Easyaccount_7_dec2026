import { NextResponse, connection } from "next/server";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { runReportAccuracyMl } from "@/lib/report-accuracy-ml";

/**
 * GET /api/ml/report-accuracy?tenantId=...
 * Independent cross-report ground-truth verifier ML (`report_accuracy_ml`).
 * Reconciles Trial Balance, Balance Sheet, Registers, Hold Exclusion, Stock & Godowns directly against PostgreSQL.
 */
export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  if (!tenantId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && access.role !== "MASTER_ADMIN" && access.role !== "AUDITOR") {
    return NextResponse.json({ error: "Workspace-wide or Auditor access required for tenant-wide report accuracy metrics." }, { status: 403 });
  }

  const report = await runReportAccuracyMl(tenantId);
  return NextResponse.json({ ok: true, ...report });
}
