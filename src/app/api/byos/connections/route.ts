import { NextResponse, connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { cloudStorageConnections, db } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { encryptSecret } from "@/lib/crypto";
import { buildOAuthAuthorizeUrl, getProviderOAuthConfig, getPublicOrigin, type ByosProvider } from "@/lib/byos";

const connectSchema = z.object({
  tenantId: z.string().uuid(),
  provider: z.enum(["GOOGLE_DRIVE", "ONEDRIVE", "DROPBOX"]),
  rootFolderPath: z
    .string()
    .min(1)
    .max(200)
    .refine((p) => !p.split(/[/\\]+/).includes(".."), "Folder path cannot contain '..' traversal segments")
    .optional(),
  accountEmail: z.string().email().optional(),
  mode: z.enum(["oauth_url", "save_folder"]).default("oauth_url"),
});

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const rows = await db
    .select({
      id: cloudStorageConnections.id,
      provider: cloudStorageConnections.provider,
      account_email: cloudStorageConnections.account_email,
      root_folder_path: cloudStorageConnections.root_folder_path,
      status: cloudStorageConnections.status,
      updated_at: cloudStorageConnections.updated_at,
    })
    .from(cloudStorageConnections)
    .where(eq(cloudStorageConnections.tenant_id, tenantId));

  const providers: ByosProvider[] = ["GOOGLE_DRIVE", "ONEDRIVE", "DROPBOX"];
  const readiness = [
    ...providers.map((p) => {
      const cfg = getProviderOAuthConfig(p);
      const conn = rows.find((r) => r.provider === p) ?? null;
      return {
        provider: p,
        label: cfg.label,
        oauthConfigured: cfg.configured,
        connection: conn,
      };
    }),
    {
      provider: "VPS_SERVER" as const,
      label: "VPS Server Storage (Own Server)",
      oauthConfigured: true,
      connection: {
        id: "vps-local",
        provider: "VPS_SERVER",
        account_email: process.env.VPS_HOST_LABEL || "VPS Server Local Vault",
        root_folder_path: process.env.VPS_STORAGE_DIR || "/var/www/myaccount-erp-v2/storage/uploads",
        status: "CONNECTED",
        updated_at: new Date(),
      },
    },
  ];

  return NextResponse.json({ providers: readiness });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = connectSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  const canConfigureTenantCloud =
    Boolean(access) &&
    (access!.role === "MASTER_ADMIN" || (access!.permissions.canCreate && !access!.permissions.entityId));
  if (!canConfigureTenantCloud) {
    return NextResponse.json(
      { error: "RBAC: workspace-wide create or Master Admin authority required for cloud storage configuration" },
      { status: 403 }
    );
  }

  if (d.mode === "oauth_url") {
    const origin = getPublicOrigin(request);
    const redirectUri =
      d.provider === "GOOGLE_DRIVE"
        ? process.env.GOOGLE_OAUTH_REDIRECT_URI ?? origin
        : `${origin}/api/byos/callback/${d.provider.toLowerCase()}`;
    const sealedState = encryptSecret(
      JSON.stringify({
        tenantId: d.tenantId,
        userId: user.id,
        folder: d.rootFolderPath ?? "/Accounting_Docs/FY_2026-27",
        iat: Date.now(),
      })
    );
    const state = d.provider === "GOOGLE_DRIVE" ? `byos_google_drive:${sealedState}` : sealedState;
    const authUrl = buildOAuthAuthorizeUrl(d.provider, redirectUri, state);
    if (!authUrl) {
      return NextResponse.json(
        {
          configured: false,
          message: `${d.provider} OAuth client credentials are not set in .env.local yet. You can still attach Direct Shareable Drive URLs on every voucher.`,
        },
        { status: 200 }
      );
    }
    return NextResponse.json({ configured: true, authUrl });
  }

  const existing = await db
    .select()
    .from(cloudStorageConnections)
    .where(
      and(
        eq(cloudStorageConnections.tenant_id, d.tenantId),
        eq(cloudStorageConnections.provider, d.provider)
      )
    )
    .limit(1);

  if (existing[0]) {
    const [updated] = await db
      .update(cloudStorageConnections)
      .set({
        root_folder_path: d.rootFolderPath ?? existing[0].root_folder_path,
        account_email: d.accountEmail ?? existing[0].account_email,
        updated_at: new Date(),
      })
      .where(eq(cloudStorageConnections.id, existing[0].id))
      .returning({
        id: cloudStorageConnections.id,
        provider: cloudStorageConnections.provider,
        root_folder_path: cloudStorageConnections.root_folder_path,
        status: cloudStorageConnections.status,
      });
    return NextResponse.json({ connection: updated });
  }

  const [created] = await db
    .insert(cloudStorageConnections)
    .values({
      tenant_id: d.tenantId,
      user_id: user.id,
      provider: d.provider,
      account_email: d.accountEmail ?? user.email ?? "",
      root_folder_path: d.rootFolderPath ?? "/Accounting_Docs/FY_2026-27",
      status: "FOLDER_CONFIGURED",
    })
    .returning({
      id: cloudStorageConnections.id,
      provider: cloudStorageConnections.provider,
      root_folder_path: cloudStorageConnections.root_folder_path,
      status: cloudStorageConnections.status,
    });

  return NextResponse.json({ connection: created }, { status: 201 });
}
