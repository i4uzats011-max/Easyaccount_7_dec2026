import { NextResponse } from "next/server";
import { connection } from "next/server";
import { eq, or } from "drizzle-orm";
import { db, tenantMembers, tenants } from "@/db";
import { requireSessionUser } from "@/lib/auth/server";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { runClosedLoopExecutorAndVerifier } from "@/lib/multi-erp-knowledge";
import {
  ensureMlModelsSeeded,
  orchestrateComplianceIntelligence,
  runCentralModelRetraining,
} from "@/lib/ml-orchestrator";
import {
  getUnifiedMlHealth,
  runUnifiedOrchestrateInsight,
} from "@/lib/unified-ml-client";
import { buildLiveMlWorkflowSnapshot } from "@/lib/ml-workflow-hub";

const ORCH_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await ensureErpSchemaReady();
  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const entityId = url.searchParams.get("entityId") || "";
  const fy = url.searchParams.get("fy") || undefined;

  let workflowHub = null;
  if (tenantId && ORCH_UUID_RE.test(tenantId)) {
    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const scopedEntity = access.permissions.entityId || (entityId && entityId !== "ALL" && ORCH_UUID_RE.test(entityId) ? entityId : null);
    workflowHub = await buildLiveMlWorkflowSnapshot({ tenantId, entityId: scopedEntity, fy }).catch(() => null);
  }

  const [models, unifiedMlStack] = await Promise.all([
    ensureMlModelsSeeded(),
    getUnifiedMlHealth(),
  ]);
  return NextResponse.json({ models, unifiedMlStack, workflowHub });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await ensureErpSchemaReady();
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (body.action === "retrain") {
    let scopedTenantId: string | undefined;
    let scopedEntityId: string | null = null;
    if (typeof body.tenantId === "string" && body.tenantId.length > 0) {
      if (!UUID_RE.test(body.tenantId)) {
        return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
      }
      const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
      if (!access || access.role !== "MASTER_ADMIN") {
        return NextResponse.json({ error: "Master Admin role required to retrain central ML models." }, { status: 403 });
      }
      scopedTenantId = body.tenantId;
      scopedEntityId = access.permissions.entityId || (typeof body.entityId === "string" && body.entityId !== "ALL" && UUID_RE.test(body.entityId) ? body.entityId : null);
    } else {
      const ownsAny = await db
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.owner_user_id, user.id))
        .limit(1);
      const memberRows =
        ownsAny.length > 0
          ? []
          : await db
              .select({ role: tenantMembers.role })
              .from(tenantMembers)
              .where(
                user.email
                  ? or(eq(tenantMembers.user_id, user.id), eq(tenantMembers.user_email, user.email))
                  : eq(tenantMembers.user_id, user.id)
              )
              .limit(20);
      const isAllowed = ownsAny.length > 0 || memberRows.some((m) => m.role === "MASTER_ADMIN");
      if (!isAllowed) {
        return NextResponse.json({ error: "Master Admin role required to retrain central ML models." }, { status: 403 });
      }
    }
    const [result, unifiedMlStack] = await Promise.all([
      runCentralModelRetraining("manual_ui_sync", scopedTenantId ? { tenantId: scopedTenantId, entityId: scopedEntityId } : undefined),
      getUnifiedMlHealth(),
    ]);
    return NextResponse.json({ ...result, unifiedMlStack });
  }
  if (body.action === "run_dual_loop" && typeof body.tenantId === "string") {
    if (!UUID_RE.test(body.tenantId)) {
      return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
    }
    const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
    if (!access || (access.role !== "MASTER_ADMIN" && access.role !== "AUDITOR")) {
      return NextResponse.json({ error: "Master Admin or Auditor role required to run compliance audit loops." }, { status: 403 });
    }
    const result = await runClosedLoopExecutorAndVerifier(body.tenantId, {
      maxIterations: Math.min(5, Math.max(1, Number.isFinite(Number(body.maxIterations)) ? Number(body.maxIterations) : 3)),
      includeOllamaReview: Boolean(body.includeOllamaReview),
    });
    return NextResponse.json(result);
  }

  const safeNum = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const [result, unifiedMl] = await Promise.all([
    orchestrateComplianceIntelligence({
      itemOrNarration: String(body.itemOrNarration ?? ""),
      voucherType: String(body.voucherType ?? "PURCHASE"),
      amount: safeNum(body.amount),
      paymentMode: (body.paymentMode as "BANK" | "CASH" | "UPI") ?? "BANK",
      hasPan: body.hasPan !== false,
      isGstEntity: body.isGstEntity !== false,
      isInterState: Boolean(body.isInterState),
      vehicleNo: typeof body.vehicleNo === "string" ? body.vehicleNo : undefined,
      cargoWeightKg: body.cargoWeightKg !== undefined && Number.isFinite(Number(body.cargoWeightKg)) ? Number(body.cargoWeightKg) : undefined,
      cargoCbm: body.cargoCbm !== undefined && Number.isFinite(Number(body.cargoCbm)) ? Number(body.cargoCbm) : undefined,
      insuranceExpiryDate: typeof body.insuranceExpiryDate === "string" ? body.insuranceExpiryDate : undefined,
    }),
    runUnifiedOrchestrateInsight({
      itemOrNarration: String(body.itemOrNarration ?? ""),
      amount: safeNum(body.amount),
      paymentMode: String(body.paymentMode ?? "BANK"),
      isInterState: Boolean(body.isInterState),
    }),
  ]);
  return NextResponse.json({ ...result, unifiedMl });
}
