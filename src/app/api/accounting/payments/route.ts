import { NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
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

  const txResult = await db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, entity_id, voucher_number, status, posting_date, total_amount, paid_amount, payment_status FROM vouchers WHERE id = ${d.voucherId}::uuid AND tenant_id = ${d.tenantId}::uuid FOR UPDATE`
    );
    const voucher = locked.rows?.[0] as
      | {
          id: string;
          entity_id: string;
          voucher_number: string;
          status: string;
          posting_date: string;
          total_amount: string;
          paid_amount: string | null;
          payment_status: string;
        }
      | undefined;
    if (!voucher) return { kind: "not_found" as const };
    if (access.permissions.entityId && access.permissions.entityId !== voucher.entity_id) {
      return { kind: "forbidden" as const };
    }
    if (voucher.status !== "POSTED") {
      return {
        kind: "bad_status" as const,
        error: `Cannot record payment against a ${voucher.status} voucher. Only POSTED vouchers can be settled.`,
      };
    }

    const [entRow] = await tx
      .select({ name: entities.name, feature_flags: entities.feature_flags, is_gst_registered: entities.is_gst_registered })
      .from(entities)
      .where(and(eq(entities.id, voucher.entity_id), eq(entities.tenant_id, d.tenantId)))
      .limit(1);
    if (entRow) {
      const ef = parseEntityFeatures(entRow.feature_flags, entRow.is_gst_registered);
      if (ef.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) && voucher.posting_date <= ef.booksLockedUntil) {
        return {
          kind: "locked" as const,
          error: `SAP OB52 Period Lock: Books for ${entRow.name} are frozen up to ${ef.booksLockedUntil}. Unlock in Company Setup (OB52) before recording payment against this voucher.`,
        };
      }
    }

    const total = Number(voucher.total_amount);
    const alreadyPaid = Number(voucher.paid_amount ?? 0);
    if (alreadyPaid + d.amount > total + 0.01) {
      return {
        kind: "overpay" as const,
        error: `Overpayment rejected: remaining balance is ₹${Math.max(0, total - alreadyPaid).toFixed(2)}, attempted ₹${d.amount.toFixed(2)}.`,
      };
    }
    const nextPaid = Math.min(total, Number((alreadyPaid + d.amount).toFixed(2)));
    const nextStatus = nextPaid >= total - 0.01 ? "PAID" : nextPaid > 0 ? "PARTIAL" : "OPEN";

    const [updated] = await tx
      .update(vouchers)
      .set({
        paid_amount: nextPaid.toFixed(2),
        payment_status: nextStatus,
      })
      .where(eq(vouchers.id, voucher.id))
      .returning();

    return { kind: "ok" as const, voucher, updated, nextStatus };
  });

  if (txResult.kind === "not_found") {
    return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
  }
  if (txResult.kind === "forbidden") {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  if (txResult.kind === "bad_status" || txResult.kind === "overpay") {
    return NextResponse.json({ error: txResult.error }, { status: 400 });
  }
  if (txResult.kind === "locked") {
    return NextResponse.json({ error: txResult.error }, { status: 403 });
  }

  const { voucher, updated, nextStatus } = txResult;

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
