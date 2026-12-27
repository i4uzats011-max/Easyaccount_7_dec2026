import { NextResponse, connection } from "next/server";
import { eq, sql } from "drizzle-orm";
import {
  cloudStorageConnections,
  db,
  entities,
  mlModelRegistry,
  tenantMembers,
  vouchers,
} from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { getTenantAuditModelKey, verifyAuditChain, type TamperEvidentAuditEntry } from "@/lib/audit-edit-log";
import { listAiGatewayModels } from "@/lib/ai";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";
import { ensureMlModelsSeeded } from "@/lib/ml-orchestrator";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId || !UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access || access.role !== "MASTER_ADMIN") {
    return NextResponse.json({ error: "Master Admin role required" }, { status: 403 });
  }

  const [entityList, memberList, byosList, voucherCountRes, models, aiModels, ghRuns, auditRow] =
    await Promise.all([
      db.select().from(entities).where(eq(entities.tenant_id, tenantId)),
      db.select().from(tenantMembers).where(eq(tenantMembers.tenant_id, tenantId)),
      db.select().from(cloudStorageConnections).where(eq(cloudStorageConnections.tenant_id, tenantId)),
      db
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(vouchers)
        .where(eq(vouchers.tenant_id, tenantId)),
      ensureMlModelsSeeded(),
      listAiGatewayModels().catch(() => ({
        ok: false,
        models: [],
        enabledCount: 0,
        billingWarning: "unavailable",
      })),
      process.env.GITHUB_REPO_SLUG?.trim() && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(process.env.GITHUB_REPO_SLUG.trim())
        ? fetch(`https://api.github.com/repos/${process.env.GITHUB_REPO_SLUG.trim()}/actions/runs?per_page=5`, {
            headers: { "User-Agent": "EasyAccount-Admin-Console" },
            cache: "no-store",
            signal: AbortSignal.timeout(8000),
          })
            .then(async (r) => (r.ok ? ((await r.json()) as { workflow_runs?: Array<Record<string, unknown>> }) : null))
            .catch(() => null)
        : Promise.resolve(null),
      db
        .select()
        .from(mlModelRegistry)
        .where(eq(mlModelRegistry.model_key, getTenantAuditModelKey(tenantId)))
        .limit(1)
        .then((rows) => rows[0] ?? null),
    ]);

  let auditEntries: TamperEvidentAuditEntry[] = [];
  if (auditRow?.parameters_json) {
    try {
      const parsed = JSON.parse(auditRow.parameters_json) as { entries?: TamperEvidentAuditEntry[] };
      if (Array.isArray(parsed.entries)) auditEntries = parsed.entries;
    } catch {
      auditEntries = [];
    }
  }
  const auditChain = verifyAuditChain(auditEntries);

  const workflowRuns = (ghRuns?.workflow_runs ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    status: r.status,
    conclusion: r.conclusion,
    sha: typeof r.head_sha === "string" ? r.head_sha.slice(0, 7) : "",
    updatedAt: r.updated_at,
    url: r.html_url,
  }));

  return NextResponse.json({
    ok: true,
    tenantId,
    stats: {
      entitiesCount: entityList.length,
      membersCount: memberList.length,
      vouchersCount: voucherCountRes[0]?.count ?? 0,
      byosLinkedCount: byosList.filter((b) => b.status === "CONNECTED" || b.status === "CONFIGURED").length,
      mlModelsCount: models.length,
      aiCatalogCount: aiModels.models.length,
      aiBillingWarning: aiModels.billingWarning ?? null,
    },
    entitiesMatrix: entityList.map((e) => ({
      id: e.id,
      companyCode: e.company_code,
      name: e.name,
      isGstRegistered: e.is_gst_registered,
      gstin: e.gstin,
      hasSavedEwayCreds: Boolean(e.eway_username && e.eway_password_enc),
      flags: parseEntityFeatures(e.feature_flags, e.is_gst_registered),
    })),
    mlModels: models,
    auditChain: {
      ...auditChain,
      totalRecorded: auditRow?.samples_trained ?? auditEntries.length,
      lastEventAt: auditEntries.length > 0 ? auditEntries[auditEntries.length - 1].timestamp : null,
    },
    backupPolicy: {
      neonSyncConfigured: Boolean(process.env.BACKUP_DATABASE_URL),
      schedule: process.env.NIGHTLY_NEON_SYNC_CRON || "30 18 * * * (00:00 IST)",
      mode: "VPS Local PostgreSQL 17 + Neon Cloud Sync",
    },
    workflowRuns,
    infrastructure: {
      authBaseUrl: process.env.NEON_AUTH_BASE_URL ?? null,
      realtimeUrl: process.env.NEON_REALTIME_URL ?? null,
      functionHostSuffix: process.env.NEON_FUNCTION_HOST_SUFFIX ?? null,
      s3Endpoint: process.env.AWS_ENDPOINT_URL_S3 ?? null,
    },
  });
}
