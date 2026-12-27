import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, vouchers } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { generateUlid, isValidNanoId } from "@/lib/nanoid";

const bodySchema = z.object({
  tenantId: z.string().uuid(),
  voucherId: z.string().uuid(),
});

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "tenantId and voucherId required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(parsed.data.tenantId, user.id, user.email);
  if (!access || (!access.permissions.canCreate && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json({ error: "Write permission required to share public invoice links." }, { status: 403 });
  }

  await ensureErpSchemaReady();

  const [v] = await db
    .select({ id: vouchers.id, entity_id: vouchers.entity_id, status: vouchers.status, public_share_id: vouchers.public_share_id })
    .from(vouchers)
    .where(and(eq(vouchers.id, parsed.data.voucherId), eq(vouchers.tenant_id, parsed.data.tenantId)))
    .limit(1);

  if (!v) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
  if (access.permissions.entityId && access.permissions.entityId !== v.entity_id) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }
  if (v.status !== "POSTED") {
    return NextResponse.json(
      { error: "Only POSTED vouchers can generate public share links." },
      { status: 400 }
    );
  }

  if (isValidNanoId(v.public_share_id)) {
    return NextResponse.json({ nanoId: v.public_share_id, publicPath: `/i/${v.public_share_id}` });
  }

  const nextId = generateUlid();
  await db
    .update(vouchers)
    .set({ public_share_id: nextId })
    .where(and(eq(vouchers.id, v.id), eq(vouchers.tenant_id, parsed.data.tenantId)));

  return NextResponse.json({ nanoId: nextId, publicPath: `/i/${nextId}` });
}
