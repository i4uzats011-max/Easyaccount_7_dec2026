import { NextResponse, connection } from "next/server";
import { eq, or, sql } from "drizzle-orm";
import { db, tenantMembers, tenants } from "@/db";
import { requireSessionUser } from "@/lib/auth/server";
import { listAiGatewayModels } from "@/lib/ai";
import { getProviderOAuthConfig, getVpsStorageRoot } from "@/lib/byos";
import { getClientIp } from "@/lib/security-guard";

function extractSafeHost(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).hostname || null;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  await connection();
  let dbOk = false;
  let dbName = "";
  try {
    const res = await db.execute(sql`SELECT current_database() AS db`);
    dbOk = true;
    dbName = String((res.rows[0] as { db?: string } | undefined)?.db ?? "neondb");
  } catch {
    dbOk = false;
  }

  // Prevent infrastructure fingerprinting (DB host, Neon branch ID, disk paths, AI URLs) on public or non-admin requests
  const ip = getClientIp(request);
  const isLoopback = ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
  let isMasterAdmin = false;
  if (!isLoopback) {
    const user = await requireSessionUser().catch(() => null);
    if (user) {
      const owns = await db
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.owner_user_id, user.id))
        .limit(1)
        .catch(() => []);
      if (owns.length > 0) {
        isMasterAdmin = true;
      } else {
        const members = await db
          .select({ role: tenantMembers.role })
          .from(tenantMembers)
          .where(
            user.email
              ? or(eq(tenantMembers.user_id, user.id), eq(tenantMembers.user_email, user.email))
              : eq(tenantMembers.user_id, user.id)
          )
          .limit(20)
          .catch(() => []);
        isMasterAdmin = members.some((m) => m.role === "MASTER_ADMIN");
      }
    }
  }
  if (!isLoopback && !isMasterAdmin) {
    return NextResponse.json(
      { ok: dbOk, status: dbOk ? "healthy" : "degraded" },
      { status: dbOk ? 200 : 503 }
    );
  }

  const ai = await listAiGatewayModels().catch(() => ({
    ok: false,
    models: [],
    enabledCount: 0,
    ollamaOk: false,
    ollamaBaseUrl: "http://127.0.0.1:11434",
    defaultModel: "gemma4:e4b",
    billingWarning: "Unavailable",
    recoveryUrl: undefined,
  }));

  const ollamaModels = ai.models.filter((m) => m.provider === "ollama").map((m) => m.id);
  const primaryDbHost = extractSafeHost(process.env.DATABASE_URL);
  const isLocalVpsDb =
    primaryDbHost === "127.0.0.1" || primaryDbHost === "localhost" || primaryDbHost === "::1";
  const backupDbHost = extractSafeHost(process.env.BACKUP_DATABASE_URL);

  return NextResponse.json({
    ok: dbOk,
    services: {
      postgres: {
        ok: dbOk,
        db: dbName,
        mode: isLocalVpsDb ? "VPS_LOCAL" : "REMOTE_CLOUD",
        host: primaryDbHost,
      },
      vpsStorage: {
        configured: Boolean(process.env.VPS_STORAGE_DIR),
        storageDir: getVpsStorageRoot(),
        backupDir: process.env.VPS_BACKUP_DIR ?? "/var/backups/myaccount-postgres",
        hostLabel: process.env.VPS_HOST_LABEL ?? "VPS Server Local Vault",
      },
      neonBackupSync: {
        configured: Boolean(process.env.BACKUP_DATABASE_URL),
        targetHost: backupDbHost,
        schedule: process.env.NIGHTLY_NEON_SYNC_CRON || "30 18 * * * (00:00 IST)",
      },
      ollama: {
        configured: Boolean(process.env.OLLAMA_BASE_URL || ai.ollamaOk),
        ok: ai.ollamaOk,
        baseUrl: ai.ollamaBaseUrl,
        defaultModel: ai.defaultModel,
        installedModelsCount: ollamaModels.length,
        models: ollamaModels,
      },
      auth: {
        configured: Boolean(process.env.NEON_AUTH_BASE_URL && process.env.NEON_AUTH_COOKIE_SECRET),
        baseUrl: process.env.NEON_AUTH_BASE_URL ?? null,
      },
      objectStorage: {
        configured: Boolean(
          process.env.AWS_ENDPOINT_URL_S3 &&
            process.env.AWS_ACCESS_KEY_ID &&
            process.env.AWS_SECRET_ACCESS_KEY
        ),
        endpoint: process.env.AWS_ENDPOINT_URL_S3 ?? null,
        region: process.env.AWS_REGION ?? null,
      },
      realtime: {
        configured: Boolean(process.env.NEON_REALTIME_URL && process.env.NEON_REALTIME_SECRET),
        url: process.env.NEON_REALTIME_URL ?? null,
      },
      functions: {
        configured: Boolean(process.env.NEON_BRANCH_ID && process.env.NEON_FUNCTION_HOST_SUFFIX),
        branchId: process.env.NEON_BRANCH_ID ?? null,
        hostSuffix: process.env.NEON_FUNCTION_HOST_SUFFIX ?? null,
      },
      aiGateway: {
        configured: Boolean(process.env.NEON_AI_GATEWAY_BASE_URL && process.env.NEON_AI_GATEWAY_TOKEN),
        enabledModels: ai.enabledCount,
        totalModels: ai.models.length,
        billingWarning: ai.billingWarning ?? null,
      },
      gstinApi: {
        configured: Boolean(process.env.GSTIN_API_KEY),
      },
      byos: {
        googleDrive: getProviderOAuthConfig("GOOGLE_DRIVE").configured,
        oneDrive: getProviderOAuthConfig("ONEDRIVE").configured,
        dropbox: getProviderOAuthConfig("DROPBOX").configured,
      },
    },
  });
}
