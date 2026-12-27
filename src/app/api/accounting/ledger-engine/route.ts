import { NextResponse } from "next/server";
import { connection } from "next/server";
import { functionBaseUrl } from "@neon/env";
import { ensureTenantAccess } from "@/lib/accounting";
import { auth, requireSessionUser } from "@/lib/auth/server";

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
    return NextResponse.json({ error: "Valid UUID tenantId required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId) {
    return NextResponse.json({ error: "Workspace-wide access required for consolidated ledger engine." }, { status: 403 });
  }

  const tokenClient = auth as unknown as {
    token: () => Promise<{
      data?: { token?: string } | null;
      error?: { message?: string } | null;
    }>;
  };
  const { data: tokenData, error: tokenErr } = await tokenClient.token();
  if (tokenErr || !tokenData?.token) {
    return NextResponse.json(
      { error: tokenErr?.message ?? "Unable to mint Neon Auth JWT" },
      { status: 401 }
    );
  }

  const ledgerFnUrl = functionBaseUrl("ledger");
  try {
    const res = await fetch(`${ledgerFnUrl}/consolidated/${encodeURIComponent(tenantId)}`, {
      headers: { Authorization: `Bearer ${tokenData.token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(
      { functionUrl: ledgerFnUrl, status: res.status, data },
      { status: res.ok ? 200 : res.status }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Ledger engine function unreachable" },
      { status: 502 }
    );
  }
}
