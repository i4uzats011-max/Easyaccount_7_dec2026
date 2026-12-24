import { NextResponse, connection } from "next/server";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { runRegulationComplianceAudit } from "@/lib/regulation-auditor";

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const tenantId = new URL(request.url).searchParams.get("tenantId");
  if (!tenantId) return NextResponse.json({ error: "tenantId required" }, { status: 400 });

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const report = await runRegulationComplianceAudit(tenantId, { includeAiVerdict: false });
  return NextResponse.json(report);
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as { tenantId?: string; modelId?: string };
  if (!body.tenantId) return NextResponse.json({ error: "tenantId required" }, { status: 400 });

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const report = await runRegulationComplianceAudit(body.tenantId, {
    includeAiVerdict: true,
    modelId: body.modelId || "myaccount-reg-auditor",
  });
  return NextResponse.json(report);
}
