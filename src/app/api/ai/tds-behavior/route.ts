import { NextResponse, connection } from "next/server";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { runTdsBehaviorAiAnalysis } from "@/lib/tds-behavior-ai";

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const entityId = url.searchParams.get("entityId") || "ALL";
  const fy = url.searchParams.get("fy") || undefined;

  if (!tenantId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const branchEntId = access.permissions.entityId;
  if (branchEntId && entityId && entityId !== "ALL" && entityId !== branchEntId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }
  const scopedEntityId = branchEntId || entityId;

  await ensureErpSchemaReady();
  const result = await runTdsBehaviorAiAnalysis({ tenantId, entityId: scopedEntityId, fy });
  return NextResponse.json({ ok: true, ...result });
}
