import { NextResponse, connection } from "next/server";
import { z } from "zod";
import { requireSessionUser } from "@/lib/auth/server";
import { ensureTenantAccess } from "@/lib/accounting";
import {
  appendAdminHsnNotification,
  getHsnDirectoryManifest,
  lookupHsnMasterFromDb,
} from "@/lib/hsn-master-db";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  if (url.searchParams.get("manifest") === "1") {
    const manifest = await getHsnDirectoryManifest();
    return NextResponse.json({ ok: true, manifest });
  }

  const hsn = (url.searchParams.get("hsn") || url.searchParams.get("code") || "").trim();
  const itemName = (url.searchParams.get("itemName") || "").trim();
  const asOfDate = (url.searchParams.get("asOfDate") || "").trim();
  const unitPriceRaw = url.searchParams.get("unitPrice");
  const qtyRaw = url.searchParams.get("qty");
  const unitCode = (url.searchParams.get("unit") || "").trim();
  if (!hsn) {
    return NextResponse.json({ error: "hsn query parameter is required" }, { status: 400 });
  }

  const result = await lookupHsnMasterFromDb(hsn, itemName, asOfDate || null, {
    unitPriceInr: unitPriceRaw !== null ? Number(unitPriceRaw) : null,
    qty: qtyRaw !== null ? Number(qtyRaw) : null,
    unitCode,
  });
  return NextResponse.json({ ok: true, ...result });
}

const adminNotificationSchema = z.object({
  tenantId: z.string().uuid(),
  code: z.string().min(2).max(16),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  gstRate: z.number().min(0).max(40),
  cessRate: z.number().min(0).max(200).optional().default(0),
  notificationNo: z.string().min(2).max(180),
  description: z.string().max(1000).optional(),
  note: z.string().max(400).optional(),
});

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = adminNotificationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }
  const d = parsed.data;
  if (!UUID_RE.test(d.tenantId)) {
    return NextResponse.json({ error: "Valid tenantId required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || access.role !== "MASTER_ADMIN") {
    return NextResponse.json(
      { error: "Master Admin access required to record CBIC HSN rate notifications." },
      { status: 403 }
    );
  }

  const res = await appendAdminHsnNotification(d);
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true, record: res.record }, { status: 201 });
}
