import { NextResponse, connection } from "next/server";
import { and, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, entities, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import {
  doesMirrorRequireEwbAndIrn,
  getMirrorTargetVoucherType,
  hasCompletedEwbAndIrn,
  isInterCompanyMirrorEligible,
  mirrorVoucherToSiblingEntity,
} from "@/lib/intercompany-mirror";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const postSchema = z.object({
  tenantId: z.string().uuid(),
  sourceVoucherId: z.string().uuid(),
  targetEntityId: z.string().uuid().optional(),
});

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = (url.searchParams.get("tenantId") || "").trim();
  const sourceVoucherId = (url.searchParams.get("sourceVoucherId") || "").trim();
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(sourceVoucherId)) {
    return NextResponse.json({ error: "Valid tenantId and sourceVoucherId UUIDs required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const [src] = await db
    .select({
      id: vouchers.id,
      entity_id: vouchers.entity_id,
      voucher_number: vouchers.voucher_number,
      voucher_type: vouchers.voucher_type,
      posting_date: vouchers.posting_date,
      party_name: vouchers.party_name,
      party_gstin: vouchers.party_gstin,
      total_amount: vouchers.total_amount,
      status: vouchers.status,
      narration: vouchers.narration,
      eway_bill_no: vouchers.eway_bill_no,
      irn_no: vouchers.irn_no,
    })
    .from(vouchers)
    .where(and(eq(vouchers.id, sourceVoucherId), eq(vouchers.tenant_id, tenantId)))
    .limit(1);
  if (!src) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });

  const [srcEntity] = await db
    .select({ id: entities.id, company_code: entities.company_code, name: entities.name })
    .from(entities)
    .where(and(eq(entities.id, src.entity_id), eq(entities.tenant_id, tenantId)))
    .limit(1);

  const siblings = await db
    .select({ id: entities.id, company_code: entities.company_code, name: entities.name, gstin: entities.gstin })
    .from(entities)
    .where(and(eq(entities.tenant_id, tenantId), ne(entities.id, src.entity_id)));

  const typeEligible = isInterCompanyMirrorEligible(src.voucher_type);
  const notCancelled = String(src.status || "").toUpperCase() !== "CANCELLED";
  const notAlreadyMirror = !String(src.narration || "").includes("[IC-MIRROR:");
  const requiresEwbAndIrn = doesMirrorRequireEwbAndIrn(src.voucher_type);
  const hasEwayBill = Boolean(String(src.eway_bill_no || "").trim());
  const hasIrn = Boolean(String(src.irn_no || "").trim());
  const ewbIrnReady = !requiresEwbAndIrn || (hasEwayBill && hasIrn);
  const eligible = typeEligible && notCancelled && notAlreadyMirror && ewbIrnReady;

  const missingDocs: string[] = [];
  if (requiresEwbAndIrn) {
    if (!hasEwayBill) missingDocs.push("E-Way Bill");
    if (!hasIrn) missingDocs.push("e-Invoice (IRN)");
  }

  const ineligibleReason = !typeEligible
    ? `Inter-company mirror is strictly limited to SALES, PURCHASE, CREDIT_NOTE, DEBIT_NOTE, and JOURNAL vouchers. ${src.voucher_type} (Banking / Payment / Receipt / Contra / Stock) is excluded.`
    : !notCancelled
      ? "Cancelled vouchers cannot be mirrored."
      : !notAlreadyMirror
        ? "This voucher is already an auto-mirrored inter-company entry."
        : !ewbIrnReady
          ? `For ${src.voucher_type}, BOTH E-Way Bill and e-Invoice (IRN) must be completed before creating an inter-company mirror. Pending: ${missingDocs.join(" & ")}.`
          : null;

  const mirrorTargetType = typeEligible ? getMirrorTargetVoucherType(src.voucher_type) : null;

  const srcGstin = (src.party_gstin || "").trim().toUpperCase();
  const srcName = (src.party_name || "").trim().toLowerCase();
  const matched =
    (srcGstin.length === 15 ? siblings.find((e) => (e.gstin || "").trim().toUpperCase() === srcGstin) : undefined) ||
    (srcName ? siblings.find((e) => (e.name || "").trim().toLowerCase() === srcName) : undefined) ||
    null;

  const mirrorTag = `[IC-MIRROR:${src.id}]`;
  const [existing] = await db
    .select({
      id: vouchers.id,
      entity_id: vouchers.entity_id,
      voucher_number: vouchers.voucher_number,
      voucher_type: vouchers.voucher_type,
      total_amount: vouchers.total_amount,
    })
    .from(vouchers)
    .where(and(eq(vouchers.tenant_id, tenantId), sql`${vouchers.narration} LIKE ${"%" + mirrorTag + "%"}`))
    .limit(1);

  return NextResponse.json({
    ok: true,
    eligible,
    ineligibleReason,
    requiresEwbAndIrn,
    hasEwayBill,
    hasIrn,
    mirrorTargetType,
    source: {
      id: src.id,
      entity_id: src.entity_id,
      entity_code: srcEntity?.company_code || "",
      entity_name: srcEntity?.name || "",
      voucher_number: src.voucher_number,
      voucher_type: src.voucher_type,
      posting_date: src.posting_date,
      party_name: src.party_name,
      party_gstin: src.party_gstin,
      total_amount: src.total_amount,
      status: src.status,
    },
    matchedSibling: matched,
    siblings,
    existingMirror: existing || null,
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid mirror payload", details: parsed.error.flatten() }, { status: 400 });
  }
  const access = await ensureTenantAccess(parsed.data.tenantId, user.id, user.email);
  if (!access || (!access.permissions.canCreate && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json({ error: "RBAC: create permission required for inter-company mirror entry" }, { status: 403 });
  }
  if (access.permissions.entityId) {
    return NextResponse.json({ error: "RBAC: cross-subsidiary mirror requires multi-branch access" }, { status: 403 });
  }

  // Explicitly reject disallowed (banking / non-eligible) voucher types and incomplete bill EWB/IRN with HTTP 400
  const [srcTypeCheck] = await db
    .select({
      voucher_type: vouchers.voucher_type,
      eway_bill_no: vouchers.eway_bill_no,
      irn_no: vouchers.irn_no,
    })
    .from(vouchers)
    .where(and(eq(vouchers.id, parsed.data.sourceVoucherId), eq(vouchers.tenant_id, parsed.data.tenantId)))
    .limit(1);
  if (!srcTypeCheck) {
    return NextResponse.json({ error: "Source voucher not found." }, { status: 404 });
  }
  if (!isInterCompanyMirrorEligible(srcTypeCheck.voucher_type)) {
    return NextResponse.json(
      {
        error: `Inter-company mirror is not allowed for ${srcTypeCheck.voucher_type}. Strictly allowed: SALES, PURCHASE, CREDIT_NOTE, DEBIT_NOTE, JOURNAL (Banking / Payment / Receipt / Contra excluded).`,
      },
      { status: 400 }
    );
  }
  if (doesMirrorRequireEwbAndIrn(srcTypeCheck.voucher_type) && !hasCompletedEwbAndIrn(srcTypeCheck)) {
    const missing: string[] = [];
    if (!String(srcTypeCheck.eway_bill_no || "").trim()) missing.push("E-Way Bill");
    if (!String(srcTypeCheck.irn_no || "").trim()) missing.push("e-Invoice (IRN)");
    return NextResponse.json(
      {
        error: `Inter-company mirror for ${srcTypeCheck.voucher_type} is allowed ONLY after both E-Way Bill and e-Invoice (IRN) are done. Pending: ${missing.join(" & ")}.`,
      },
      { status: 400 }
    );
  }

  try {
    const result = await mirrorVoucherToSiblingEntity({
      tenantId: parsed.data.tenantId,
      sourceVoucherId: parsed.data.sourceVoucherId,
      targetEntityId: parsed.data.targetEntityId,
      actorUserId: user.id,
      actorEmail: user.email || user.id,
    });
    return NextResponse.json(result, { status: result.alreadyExisted ? 200 : 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Inter-company mirror failed" },
      { status: 400 }
    );
  }
}
