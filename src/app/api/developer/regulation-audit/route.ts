import { NextResponse, connection } from "next/server";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { runRegulationComplianceAudit } from "@/lib/regulation-auditor";
import { evaluateKnowledgeAndDesignGate } from "@/lib/knowledge-design-gate";
import {
  ERP_FOUR_STAGE_FLOW,
  FOUR_ERP_KNOWLEDGE_PILLARS,
  runClosedLoopExecutorAndVerifier,
  runDualModelPurchaseAndErpVerification,
} from "@/lib/multi-erp-knowledge";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const tenantId = new URL(request.url).searchParams.get("tenantId");
  if (!tenantId || !UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && access.role !== "MASTER_ADMIN" && access.role !== "AUDITOR") {
    return NextResponse.json({ error: "Workspace-wide or Auditor access required for compliance audit reports." }, { status: 403 });
  }

  const [report, dualModelReport] = await Promise.all([
    runRegulationComplianceAudit(tenantId, { includeAiVerdict: false }),
    runDualModelPurchaseAndErpVerification(tenantId),
  ]);
  const designGateReport = evaluateKnowledgeAndDesignGate(process.cwd());

  return NextResponse.json({
    ...report,
    dualModelReport,
    designGateReport,
    erpPillars: FOUR_ERP_KNOWLEDGE_PILLARS,
    stageFlow: ERP_FOUR_STAGE_FLOW,
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    tenantId?: string;
    modelId?: string;
    action?: "ai_reg_audit" | "run_dual_loop";
  };
  if (!body.tenantId || !UUID_RE.test(body.tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access || (access.role !== "MASTER_ADMIN" && access.role !== "AUDITOR")) {
    return NextResponse.json({ error: "Master Admin or Auditor role required to run compliance audit loops." }, { status: 403 });
  }

  const designGateReport = evaluateKnowledgeAndDesignGate(process.cwd());

  if (body.action === "run_dual_loop") {
    const [dualLoopResult, report] = await Promise.all([
      runClosedLoopExecutorAndVerifier(body.tenantId, {
        maxIterations: 3,
        includeOllamaReview: true,
      }),
      runRegulationComplianceAudit(body.tenantId, { includeAiVerdict: false }),
    ]);
    return NextResponse.json({
      ...report,
      dualLoopResult,
      dualModelReport: dualLoopResult.finalReport,
      designGateReport,
      erpPillars: FOUR_ERP_KNOWLEDGE_PILLARS,
      stageFlow: ERP_FOUR_STAGE_FLOW,
    });
  }

  const [report, dualModelReport] = await Promise.all([
    runRegulationComplianceAudit(body.tenantId, {
      includeAiVerdict: true,
      modelId: body.modelId || "myaccount-reg-auditor",
    }),
    runDualModelPurchaseAndErpVerification(body.tenantId),
  ]);
  return NextResponse.json({
    ...report,
    dualModelReport,
    designGateReport,
    erpPillars: FOUR_ERP_KNOWLEDGE_PILLARS,
    stageFlow: ERP_FOUR_STAGE_FLOW,
  });
}
