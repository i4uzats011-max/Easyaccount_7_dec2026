import { NextResponse } from "next/server";
import { connection } from "next/server";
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

export async function GET() {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await ensureErpSchemaReady();
  const [models, unifiedMlStack] = await Promise.all([
    ensureMlModelsSeeded(),
    getUnifiedMlHealth(),
  ]);
  return NextResponse.json({ models, unifiedMlStack });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await ensureErpSchemaReady();
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (body.action === "retrain") {
    const [result, unifiedMlStack] = await Promise.all([
      runCentralModelRetraining("manual_ui_sync"),
      getUnifiedMlHealth(),
    ]);
    return NextResponse.json({ ...result, unifiedMlStack });
  }
  if (body.action === "run_dual_loop" && typeof body.tenantId === "string") {
    const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const result = await runClosedLoopExecutorAndVerifier(body.tenantId, {
      maxIterations: Math.min(5, Math.max(1, Number(body.maxIterations ?? 3))),
      includeOllamaReview: Boolean(body.includeOllamaReview),
    });
    return NextResponse.json(result);
  }

  const [result, unifiedMl] = await Promise.all([
    orchestrateComplianceIntelligence({
      itemOrNarration: String(body.itemOrNarration ?? ""),
      voucherType: String(body.voucherType ?? "PURCHASE"),
      amount: Number(body.amount ?? 0),
      paymentMode: (body.paymentMode as "BANK" | "CASH" | "UPI") ?? "BANK",
      hasPan: body.hasPan !== false,
      isGstEntity: body.isGstEntity !== false,
      isInterState: Boolean(body.isInterState),
      vehicleNo: typeof body.vehicleNo === "string" ? body.vehicleNo : undefined,
      cargoWeightKg: body.cargoWeightKg !== undefined ? Number(body.cargoWeightKg) : undefined,
      cargoCbm: body.cargoCbm !== undefined ? Number(body.cargoCbm) : undefined,
      insuranceExpiryDate: typeof body.insuranceExpiryDate === "string" ? body.insuranceExpiryDate : undefined,
    }),
    runUnifiedOrchestrateInsight({
      itemOrNarration: String(body.itemOrNarration ?? ""),
      amount: Number(body.amount ?? 0),
      paymentMode: String(body.paymentMode ?? "BANK"),
      isInterState: Boolean(body.isInterState),
    }),
  ]);
  return NextResponse.json({ ...result, unifiedMl });
}
