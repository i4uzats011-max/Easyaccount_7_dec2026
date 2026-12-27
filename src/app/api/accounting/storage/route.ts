import { NextResponse, connection } from "next/server";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { listBucketKeys, uploadSystemAsset } from "@/lib/storage";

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
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const objects = await listBucketKeys(`reports/${tenantId}/`, "assets");
  return NextResponse.json({ bucket: "assets", objects });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    tenantId?: string;
    fileName?: string;
    content?: string;
    bucket?: "assets" | "uploads";
  };
  if (!body.tenantId || !UUID_RE.test(body.tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "RBAC: storage upload permission denied" }, { status: 403 });
  }
  if (typeof body.content === "string" && body.content.length > 10 * 1024 * 1024) {
    return NextResponse.json({ error: "Content payload exceeds 10 MB limit" }, { status: 413 });
  }

  const safeName = (body.fileName ?? `system-export-${Date.now()}.json`)
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/\.{2,}/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 120) || `system-export-${Date.now()}.json`;
  const key = `reports/${body.tenantId}/${safeName}`;
  const uploaded = await uploadSystemAsset(
    key,
    body.content ?? JSON.stringify({ exportedAt: new Date().toISOString(), tenantId: body.tenantId }),
    safeName.endsWith(".json") ? "application/json" : "text/plain",
    body.bucket === "uploads" ? "uploads" : "assets"
  );

  return NextResponse.json({ ok: true, ...uploaded }, { status: 201 });
}
