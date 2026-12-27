import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, entities, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";

const paymentSchema = z.object({
  tenantId: z.string().uuid(),
  voucherId: z.string().uuid(),
  amount: z.number().positive(),
});

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = paymentSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || (!access.permissions.canCreate && !access.permissions.canPost)) {
    return NextResponse.json({ error: "RBAC: payment recording permission denied" }, { status: 403 });
  }

  const [voucher] = await db
    .select()
    .from(vouchers)
    .where(and(eq(vouchers.id, d.voucherId), eq(vouchers.tenant_id, d.tenantId)))
    .limit(1);
  if (!voucher) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
  if (voucher.status === "CANCELLED") {
    return NextResponse.json({ error: "Cannot record payment against a CANCELLED voucher." }, { status: 400 });
  }

  const [entRow] = await db
    .select({ name: entities.name, feature_flags: entities.feature_flags, is_gst_registered: entities.is_gst_registered })
    .from(entities)
    .where(and(eq(entities.id, voucher.entity_id), eq(entities.tenant_id, d.tenantId)))
    .limit(1);
  if (entRow) {
    const ef = parseEntityFeatures(entRow.feature_flags, entRow.is_gst_registered);
    if (ef.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) && voucher.posting_date <= ef.booksLockedUntil) {
      return NextResponse.json(
        { error: `SAP OB52 Period Lock: Books for ${entRow.name} are frozen up to ${ef.booksLockedUntil}. Unlock in Company Setup (OB52) before recording payment against this voucher.` },
        { status: 403 }
      );
    }
  }

  const total = Number(voucher.total_amount);
  const nextPaid = Math.min(total, Number((Number(voucher.paid_amount ?? 0) + d.amount).toFixed(2)));
  const nextStatus = nextPaid >= total - 0.01 ? "PAID" : nextPaid > 0 ? "PARTIAL" : "OPEN";

  const [updated] = await db
    .update(vouchers)
    .set({
      paid_amount: nextPaid.toFixed(2),
      payment_status: nextStatus,
    })
    .where(eq(vouchers.id, voucher.id))
    .returning();

  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    actorUserId: user.id,
    actorEmail: user.email || undefined,
    action: "PAYMENT_RECORDED",
    resourceType: "VOUCHER",
    resourceId: voucher.id,
    summary: `Recorded ₹${d.amount.toFixed(2)} against ${voucher.voucher_number} (${voucher.payment_status} → ${nextStatus})`,
    before: { paidAmount: voucher.paid_amount, paymentStatus: voucher.payment_status },
    after: { paidAmount: updated.paid_amount, paymentStatus: updated.payment_status },
  });

  return NextResponse.json({ ok: true, voucher: updated });
}
