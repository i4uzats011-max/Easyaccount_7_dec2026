import fs from "node:fs";
import path from "node:path";
import { NextResponse, connection } from "next/server";
import { eq, or } from "drizzle-orm";
import { db, tenantMembers, tenants } from "@/db";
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

async function isMasterAdminOrOwner(userId: string, userEmail?: string | null): Promise<boolean> {
  const owns = await db
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.owner_user_id, userId))
    .limit(1);
  if (owns.length > 0) return true;
  const members = await db
    .select({ role: tenantMembers.role })
    .from(tenantMembers)
    .where(
      userEmail
        ? or(eq(tenantMembers.user_id, userId), eq(tenantMembers.user_email, userEmail))
        : eq(tenantMembers.user_id, userId)
    )
    .limit(20);
  return members.some((m) => m.role === "MASTER_ADMIN");
}

export async function GET() {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const canReadServerReport = await isMasterAdminOrOwner(user.id, user.email);
  const liveStatus = canReadServerReport ? await getAbcLiveStatus(user.email || "") : null;

  let cachedDryRun: unknown = null;
  const cachedPath = path.join(/*turbopackIgnore: true*/ process.cwd(), "xml", "_abc_dry_run_report.json");
  if (canReadServerReport && fs.existsSync(/*turbopackIgnore: true*/ cachedPath)) {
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
  const allowed = await isMasterAdminOrOwner(user.id, user.email);
  if (!allowed) {
    return NextResponse.json(
      { error: "Master Admin role required to run server-staged ABC XML operations." },
      { status: 403 }
    );
  }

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
