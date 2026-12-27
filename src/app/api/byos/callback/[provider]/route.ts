import { NextResponse, connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { cloudStorageConnections, db } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { getProviderOAuthConfig, getPublicOrigin, type ByosProvider } from "@/lib/byos";

const PROVIDER_MAP: Record<string, ByosProvider> = {
  google_drive: "GOOGLE_DRIVE",
  onedrive: "ONEDRIVE",
  dropbox: "DROPBOX",
};

export async function GET(
  request: Request,
  context: { params: Promise<{ provider: string }> }
) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.redirect(new URL("/auth/sign-in", request.url));

  const { provider: rawProvider } = await context.params;
  const provider = PROVIDER_MAP[rawProvider.toLowerCase()];
  if (!provider) return NextResponse.json({ error: "Unknown BYOS provider" }, { status: 400 });

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const stateRaw = url.searchParams.get("state");
  if (!code || !stateRaw) {
    return NextResponse.redirect(new URL("/?byos=missing_code", request.url));
  }

  let state: { tenantId: string; userId: string; folder?: string; iat?: number };
  try {
    const cleaned = stateRaw.startsWith("byos_google_drive:")
      ? stateRaw.slice("byos_google_drive:".length)
      : stateRaw;
    const decrypted = decryptSecret(cleaned);
    if (!decrypted) {
      return NextResponse.redirect(new URL("/?byos=invalid_state", request.url));
    }
    state = JSON.parse(decrypted);
  } catch {
    return NextResponse.redirect(new URL("/?byos=invalid_state", request.url));
  }

  if (state.userId !== user.id || !state.tenantId) {
    return NextResponse.redirect(new URL("/?byos=user_mismatch", request.url));
  }
  if (typeof state.iat !== "number" || Date.now() - state.iat > 15 * 60_000) {
    return NextResponse.redirect(new URL("/?byos=state_expired", request.url));
  }

  const access = await ensureTenantAccess(state.tenantId, user.id, user.email);
  if (!access || (!access.permissions.canCreate && access.role !== "MASTER_ADMIN")) {
    return NextResponse.redirect(new URL("/?byos=forbidden_tenant", request.url));
  }

  const cfg = getProviderOAuthConfig(provider);
  if (!cfg.configured || !cfg.clientId || !cfg.clientSecret) {
    return NextResponse.redirect(new URL("/?byos=not_configured", request.url));
  }

  const publicOrigin = getPublicOrigin(request);
  const redirectUri =
    provider === "GOOGLE_DRIVE"
      ? process.env.GOOGLE_OAUTH_REDIRECT_URI ?? publicOrigin
      : `${publicOrigin}/api/byos/callback/${rawProvider.toLowerCase()}`;
  const form = new URLSearchParams({
    code,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });

  let tokenRes: Response;
  try {
    tokenRes = await fetch(cfg.tokenUrl, {
      method: "POST",
      signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
  } catch {
    return NextResponse.redirect(new URL("/?byos=token_error", request.url));
  }

  if (!tokenRes.ok) {
    return NextResponse.redirect(new URL("/?byos=token_error", request.url));
  }

  const tokenData = (await tokenRes.json().catch(() => null)) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  } | null;
  if (!tokenData?.access_token) {
    return NextResponse.redirect(new URL("/?byos=token_error", request.url));
  }

  const expiresAt = tokenData.expires_in
    ? new Date(Date.now() + tokenData.expires_in * 1000)
    : null;

  const existing = await db
    .select()
    .from(cloudStorageConnections)
    .where(
      and(
        eq(cloudStorageConnections.tenant_id, state.tenantId),
        eq(cloudStorageConnections.provider, provider)
      )
    )
    .limit(1);

  const encryptedAccessToken = tokenData.access_token ? encryptSecret(tokenData.access_token) : "";
  const encryptedRefreshToken = tokenData.refresh_token ? encryptSecret(tokenData.refresh_token) : "";

  if (existing[0]) {
    await db
      .update(cloudStorageConnections)
      .set({
        access_token: encryptedAccessToken,
        refresh_token: encryptedRefreshToken || existing[0].refresh_token,
        token_expires_at: expiresAt,
        status: "CONNECTED",
        updated_at: new Date(),
      })
      .where(eq(cloudStorageConnections.id, existing[0].id));
  } else {
    await db.insert(cloudStorageConnections).values({
      tenant_id: state.tenantId,
      user_id: user.id,
      provider,
      account_email: user.email ?? "",
      root_folder_path: state.folder ?? "/Accounting_Docs/FY_2026-27",
      access_token: encryptedAccessToken,
      refresh_token: encryptedRefreshToken,
      token_expires_at: expiresAt,
      status: "CONNECTED",
    });
  }

  return NextResponse.redirect(new URL(`/?byos=connected_${provider.toLowerCase()}`, request.url));
}
