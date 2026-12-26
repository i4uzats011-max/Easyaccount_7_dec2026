import fs from "node:fs";
import path from "node:path";
import { NextResponse, connection } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import {
  ABC_HOLDING_PROFILE,
  ABC_INFRASTRUCTURE_PHASES,
  ABC_MACHINERY_AND_TRADING_ACCOUNTS,
  ABC_ML_AND_MACHINE_PIPELINE,
} from "@/lib/abc-blueprint-catalog";
import {
  executeAbcGroupLiveImportAndTrain,
  getAbcLiveStatus,
  inspectAbcXmlDirectory,
  provisionAbcStructureOnly,
} from "@/lib/abc-group-structure";

export async function GET() {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const liveStatus = await getAbcLiveStatus(user.email || "");

  let cachedDryRun: unknown = null;
  const cachedPath = path.join(/*turbopackIgnore: true*/ process.cwd(), "xml", "_abc_dry_run_report.json");
  if (fs.existsSync(/*turbopackIgnore: true*/ cachedPath)) {
    try {
      cachedDryRun = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ cachedPath, "utf8"));
    } catch {
      cachedDryRun = null;
    }
  }

  return NextResponse.json({
    ok: true,
    blueprint: {
      holding: ABC_HOLDING_PROFILE,
      phases: ABC_INFRASTRUCTURE_PHASES,
      machineryAccounts: ABC_MACHINERY_AND_TRADING_ACCOUNTS,
      mlAndMachinePipeline: ABC_ML_AND_MACHINE_PIPELINE,
    },
    liveStatus,
    cachedDryRun,
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    action?: "dry_run" | "provision_structure" | "execute_import_and_train";
    ownerEmail?: string;
    confirmLiveImport?: boolean;
    replaceExisting?: boolean;
    includeOllamaReview?: boolean;
  };

  if (body.action === "dry_run") {
    const report = await inspectAbcXmlDirectory();
    const outDir = path.join(/*turbopackIgnore: true*/ process.cwd(), "xml");
    const outPath = path.join(/*turbopackIgnore: true*/ outDir, "_abc_dry_run_report.json");
    if (fs.existsSync(/*turbopackIgnore: true*/ outDir)) {
      fs.writeFileSync(/*turbopackIgnore: true*/ outPath, JSON.stringify(report, null, 2), "utf8");
    }
    return NextResponse.json({ ok: true, mode: "dry_run", report });
  }

  if (body.action === "provision_structure") {
    const provisioned = await provisionAbcStructureOnly({
      ownerEmail: user.email || "",
      userId: user.id,
    });
    return NextResponse.json({
      ok: true,
      mode: "structure_only",
      tenantId: provisioned.tenant.id,
      holdingEntityId: provisioned.holdingEntity.id,
      subsidiaryCount: provisioned.subsidiaryEntities.length,
    });
  }

  if (body.action === "execute_import_and_train") {
    if (!body.confirmLiveImport) {
      return NextResponse.json(
        {
          error:
            "Explicit confirmation (confirmLiveImport: true) required before running bulk XML live import.",
        },
        { status: 400 }
      );
    }
    const result = await executeAbcGroupLiveImportAndTrain({
      ownerEmail: user.email || "",
      userId: user.id,
      replaceExisting: Boolean(body.replaceExisting),
      includeOllamaReview: Boolean(body.includeOllamaReview),
    });
    return NextResponse.json(result);
  }

  return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
}
