import { NextResponse } from "next/server";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { sealLiveVouchersQuery } from "@/lib/realtime";

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as { tenantId?: string };
  if (!body.tenantId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID is required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const sealedQuery = await sealLiveVouchersQuery(body.tenantId, access.permissions.entityId);
  if (!sealedQuery) {
    return NextResponse.json(
      { error: "Neon Realtime is not configured in this environment." },
      { status: 503 }
    );
  }

  return NextResponse.json(sealedQuery, {
    headers: { "Cache-Control": "no-store" },
  });
}
