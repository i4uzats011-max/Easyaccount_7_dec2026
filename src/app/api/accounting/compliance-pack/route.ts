import { NextResponse, connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import {
  buildEnterpriseCompliancePack,
  decideVoucherApproval,
  recordComplianceAuditEvent,
} from "@/lib/enterprise-compliance-pack";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const entityId = url.searchParams.get("entityId");
  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && entityId && entityId !== "ALL" && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  const pack = await buildEnterpriseCompliancePack(tenantId, access.permissions.entityId || entityId);
  return NextResponse.json(pack);
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    tenantId?: string;
    action?: "MAKER_CHECKER_DECISION" | "LOG_VENDOR_ALERT";
    voucherId?: string;
    decision?: "APPROVE_POST" | "REJECT_CANCEL";
    remarks?: string;
    partyName?: string;
  };
  if (!body.tenantId || !UUID_RE.test(body.tenantId) || !body.action) {
    return NextResponse.json({ error: "Valid tenantId UUID and action required" }, { status: 400 });
  }
  if (body.voucherId && !UUID_RE.test(body.voucherId)) {
    return NextResponse.json({ error: "Valid voucherId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  if (body.action === "MAKER_CHECKER_DECISION") {
    if (!access.permissions.canPost) {
      return NextResponse.json({ error: "RBAC: Maker-Checker approval requires posting authority (Owner/Admin/Manager)" }, { status: 403 });
    }
    if (!body.voucherId || !body.decision) {
      return NextResponse.json({ error: "voucherId and decision required" }, { status: 400 });
    }
    if (access.permissions.entityId) {
      const [vCheck] = await db
        .select({ entity_id: vouchers.entity_id })
        .from(vouchers)
        .where(and(eq(vouchers.id, body.voucherId), eq(vouchers.tenant_id, body.tenantId)))
        .limit(1);
      if (!vCheck) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
      if (vCheck.entity_id !== access.permissions.entityId) {
        return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
      }
    }
    let updated;
    try {
      updated = await decideVoucherApproval({
        tenantId: body.tenantId,
        voucherId: body.voucherId,
        decision: body.decision,
        actorUserId: user.id,
        actorEmail: user.email || user.id,
        remarks: body.remarks,
      });
    } catch (err) {
      const statusCode = (err as { statusCode?: number })?.statusCode || 400;
      const msg = err instanceof Error ? err.message : "Approval failed";
      return NextResponse.json({ error: msg }, { status: statusCode });
    }
    if (!updated) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
    return NextResponse.json({ ok: true, voucher: updated });
  }

  if (body.action === "LOG_VENDOR_ALERT") {
    if (!access.permissions.canCreate && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "RBAC: permission denied to dispatch vendor alerts" }, { status: 403 });
    }
    if (access.permissions.entityId && body.voucherId) {
      const [vCheck] = await db
        .select({ entity_id: vouchers.entity_id })
        .from(vouchers)
        .where(and(eq(vouchers.id, body.voucherId), eq(vouchers.tenant_id, body.tenantId)))
        .limit(1);
      if (vCheck && vCheck.entity_id !== access.permissions.entityId) {
        return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
      }
    }
    await recordComplianceAuditEvent({
      tenantId: body.tenantId,
      voucherId: body.voucherId ?? null,
      actionType: "VENDOR_180D_ALERT_DISPATCHED",
      actorEmail: user.email || user.id,
      newState: "SENT",
      remarks: body.remarks || `Alert prepared for ${body.partyName || "Vendor"}`,
    });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
}
