import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";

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
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const [voucher] = await db
    .select()
    .from(vouchers)
    .where(and(eq(vouchers.id, d.voucherId), eq(vouchers.tenant_id, d.tenantId)))
    .limit(1);
  if (!voucher) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
  if (voucher.status === "CANCELLED") {
    return NextResponse.json({ error: "Cannot record payment against a CANCELLED voucher." }, { status: 400 });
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

  return NextResponse.json({ ok: true, voucher: updated });
}
