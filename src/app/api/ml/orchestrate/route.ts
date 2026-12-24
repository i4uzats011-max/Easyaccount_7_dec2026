import { NextResponse } from "next/server";
import { connection } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import {
  ensureMlModelsSeeded,
  orchestrateComplianceIntelligence,
  runCentralModelRetraining,
} from "@/lib/ml-orchestrator";

export async function GET() {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const models = await ensureMlModelsSeeded();
  return NextResponse.json({ models });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (body.action === "retrain") {
    const result = await runCentralModelRetraining("manual_ui_sync");
    return NextResponse.json(result);
  }

  const result = await orchestrateComplianceIntelligence({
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
  });
  return NextResponse.json(result);
}
