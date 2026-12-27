import { NextResponse, connection } from "next/server";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { askAccountingCopilotDetailed, listAiGatewayModels } from "@/lib/ai";
import { getChatbotBootstrapMetadata } from "@/lib/smart-erp-chatbot";

export async function GET() {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const catalog = await listAiGatewayModels();
  return NextResponse.json(catalog);
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    prompt?: string;
    modelId?: string;
    contextSummary?: string;
    tenantId?: string;
    entityId?: string | null;
  };
  const cleanPrompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 4000) : "";
  if (!cleanPrompt) {
    return NextResponse.json({ error: "prompt is required" }, { status: 400 });
  }

  let enrichedContext = typeof body.contextSummary === "string" ? body.contextSummary.slice(0, 6000) : "";
  if (body.tenantId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.tenantId)) {
      return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
    }
    const access = await ensureTenantAccess(body.tenantId, user.id, user.email).catch(() => null);
    if (!access) {
      return NextResponse.json({ error: "Forbidden: no access to tenant" }, { status: 403 });
    }
    const branchEntId = access.permissions.entityId;
    if (body.entityId && body.entityId !== "ALL" && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.entityId)) {
      return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
    }
    if (branchEntId && body.entityId && body.entityId !== "ALL" && body.entityId !== branchEntId) {
      return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
    }
    const effectiveEntityId = branchEntId || (body.entityId && body.entityId !== "ALL" ? body.entityId : null);
    const meta = await getChatbotBootstrapMetadata(body.tenantId, effectiveEntityId).catch(() => null);
    if (meta) {
      enrichedContext = [
        `Tenant=${meta.tenant?.name || body.tenantId}, Entities=${meta.entities.length}, PostedVouchers=${meta.stats.postedVouchers}, PreTrainedModels=${meta.mlRegistry.totalModels}(samples=${meta.mlRegistry.maxSamplesTrained}, avgAcc=${meta.mlRegistry.avgAccuracyScore})`,
        enrichedContext,
      ]
        .filter(Boolean)
        .join("\n");
    }
  }

  try {
    const result = await askAccountingCopilotDetailed(
      cleanPrompt,
      body.modelId || undefined,
      enrichedContext || undefined
    );
    return NextResponse.json({
      ok: true,
      answer: result.answer,
      modelUsed: result.modelUsed,
      providerUsed: result.providerUsed,
      latencyMs: result.latencyMs,
      failoverTrace: result.failoverTrace,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "AI service error";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
