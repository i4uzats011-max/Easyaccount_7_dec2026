import { NextResponse, connection } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import {
  bankAllocations,
  chartOfAccounts,
  db,
  entities,
  inventoryItems,
  inventoryMovements,
  journalLines,
  unitMasters,
  voucherInventoryLines,
  vouchers,
} from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { resolveDualUnitDeduction } from "@/lib/unit-conversion";
import {
  bulkUpdatePartyMsme,
  duplicateVoucherById,
  runDisplayReport,
  updateVoucherAuditState,
} from "@/lib/display-reports-engine";

const postActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update_msme"),
    tenantId: z.string().uuid(),
    updates: z.array(
      z.object({
        partyId: z.string().uuid(),
        enterpriseType: z.string().max(40),
        udyamRegNo: z.string().max(40).default(""),
        activityType: z.string().max(40).default(""),
        defaultCreditPeriod: z.number().int().min(0).max(365).default(30),
        maintainBillByBill: z.boolean().default(true),
      })
    ).min(1),
  }),
  z.object({
    action: z.literal("update_gst_rate"),
    tenantId: z.string().uuid(),
    kind: z.enum(["STOCK_ITEM", "LEDGER"]),
    id: z.string().uuid(),
    gstRate: z.number().min(0).max(40),
    hsnSac: z.string().max(24).default(""),
    effectiveFrom: z
      .string()
      .max(20)
      .default(() => {
        const d = new Date(Date.now() + 330 * 60_000);
        return `${d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1}-04-01`;
      }),
  }),
  z.object({
    action: z.literal("update_uqc"),
    tenantId: z.string().uuid(),
    unitId: z.string().uuid(),
    uqcCode: z.string().min(2).max(40),
  }),
  z.object({
    action: z.literal("update_voucher_audit"),
    tenantId: z.string().uuid(),
    voucherIds: z.array(z.string().uuid()).min(1),
    auditStatus: z.enum([
      "NOT_VERIFIED",
      "VERIFIED",
      "INTERNAL_OBS_PENDING",
      "INTERNAL_OBS_CLARIFIED",
      "EXTERNAL_CLAR_PENDING",
      "EXTERNAL_CLAR_CLARIFIED",
    ]).optional(),
    auditNote: z.string().max(500).optional(),
    isManuallySampled: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("update_voucher_status"),
    tenantId: z.string().uuid(),
    voucherId: z.string().uuid(),
    status: z.enum(["POSTED", "DRAFT", "CANCELLED", "OPTIONAL"]).optional(),
    effectiveDate: z.string().max(20).optional(),
    gstFilingStatus: z.enum(["NOT_FILED", "READY", "UPLOADED", "FILED"]).optional(),
    gstArnNo: z.string().max(64).optional(),
    ewayBillNo: z.string().max(40).optional(),
    ewayPartBUpdated: z.boolean().optional(),
    ewayValidUntil: z.string().max(24).optional(),
    vehicleNo: z.string().max(32).optional(),
    transporterId: z.string().max(32).optional(),
  }),
  z.object({
    action: z.literal("update_challan"),
    tenantId: z.string().uuid(),
    bankAllocId: z.string().uuid(),
    cpin: z.string().max(40).default(""),
    cin: z.string().max(40).default(""),
    brnUtr: z.string().max(64).default(""),
    bankersDate: z.string().max(20).default(""),
  }),
  z.object({
    action: z.literal("duplicate_voucher"),
    tenantId: z.string().uuid(),
    voucherId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("mark_period_filed"),
    tenantId: z.string().uuid(),
    voucherIds: z.array(z.string().uuid()).min(1),
    arnNo: z.string().max(64).default(""),
  }),
]);

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const mode = url.searchParams.get("mode") || "trial_balance";
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const entityIdsParam = url.searchParams.get("entityIds") || url.searchParams.get("entityId") || "";
  const rawEntityIds =
    entityIdsParam && entityIdsParam !== "ALL"
      ? entityIdsParam.split(",").map((s) => s.trim()).filter((s) => s && s !== "ALL" && UUID_RE.test(s))
      : null;
  const branchEntityId = access.permissions.entityId;
  if (branchEntityId && rawEntityIds && rawEntityIds.some((id) => id !== branchEntityId)) {
    return NextResponse.json({ error: "Forbidden for requested branch/entity." }, { status: 403 });
  }
  const entityIds = branchEntityId ? [branchEntityId] : rawEntityIds;

  const ageingParam = url.searchParams.get("ageingBuckets");
  const ageingBuckets = ageingParam
    ? ageingParam.split(",").map((n) => Number(n.trim())).filter((n) => Number.isFinite(n) && n > 0)
    : null;

  const data = await runDisplayReport(mode, {
    tenantId,
    entityIds,
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
    search: url.searchParams.get("search"),
    voucherType: url.searchParams.get("voucherType"),
    groupName: url.searchParams.get("groupName"),
    ledgerId: url.searchParams.get("ledgerId"),
    ledgerName: url.searchParams.get("ledgerName"),
    stockItemId: url.searchParams.get("stockItemId"),
    stockItemName: url.searchParams.get("stockItemName"),
    godownName: url.searchParams.get("godownName"),
    stockGroupName: url.searchParams.get("stockGroupName"),
    stockCategoryName: url.searchParams.get("stockCategoryName"),
    valuationMethod: url.searchParams.get("valuationMethod"),
    ageingBuckets,
    hideCancelled: url.searchParams.get("hideCancelled") === "true",
    includeOptional: url.searchParams.get("includeOptional") === "true",
    retPeriod: url.searchParams.get("retPeriod"),
    gstReturnType: url.searchParams.get("gstReturnType"),
    limit: Number(url.searchParams.get("limit") || "250") || 250,
  });

  return NextResponse.json({ ok: true, ...data });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = postActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access) {
    return NextResponse.json({ error: "RBAC: permission denied" }, { status: 403 });
  }
  // External AUDITOR role is strictly limited to audit verification notes; all accounting/master mutations require posting authority
  const canAuditOnly = d.action === "update_voucher_audit" && access.role === "AUDITOR";
  if (!canAuditOnly && !access.permissions.canPost && access.role !== "MASTER_ADMIN") {
    return NextResponse.json(
      { error: `RBAC: posting authority required for "${d.action}" (AUDITOR may only update audit verification notes).` },
      { status: 403 }
    );
  }
  if (
    access.permissions.entityId &&
    d.action !== "update_voucher_status"
  ) {
    return NextResponse.json(
      { error: "Workspace-wide access required for this batch reporting action." },
      { status: 403 }
    );
  }

  await ensureErpSchemaReady();

  if (d.action === "update_msme") {
    const count = await bulkUpdatePartyMsme(d.tenantId, d.updates);
    return NextResponse.json({ ok: true, updated: count });
  }

  if (d.action === "update_gst_rate") {
    if (d.kind === "STOCK_ITEM") {
      const [existingItem] = await db
        .select({
          hsn_code: inventoryItems.hsn_code,
          hsn_history: inventoryItems.hsn_history,
          gst_rate: inventoryItems.gst_rate,
          gst_rate_history: inventoryItems.gst_rate_history,
          effective_from: inventoryItems.effective_from,
        })
        .from(inventoryItems)
        .where(and(eq(inventoryItems.tenant_id, d.tenantId), eq(inventoryItems.id, d.id)))
        .limit(1);
      if (!existingItem) return NextResponse.json({ error: "Stock item not found" }, { status: 404 });
      const nextHsn = d.hsnSac.trim();
      const baseEff = existingItem.effective_from || d.effectiveFrom;
      let gstHist: Array<{ effectiveFrom: string; gstRate: number }> = [];
      let hsnHist: Array<{ effectiveFrom: string; hsnCode: string }> = [];
      try { gstHist = JSON.parse(existingItem.gst_rate_history || "[]"); } catch { gstHist = []; }
      try { hsnHist = JSON.parse(existingItem.hsn_history || "[]"); } catch { hsnHist = []; }
      if (gstHist.length === 0) gstHist.push({ effectiveFrom: baseEff, gstRate: Number(existingItem.gst_rate || 0) });
      gstHist = gstHist.filter((h) => h.effectiveFrom !== d.effectiveFrom);
      gstHist.push({ effectiveFrom: d.effectiveFrom, gstRate: d.gstRate });
      gstHist.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
      if (nextHsn) {
        if (hsnHist.length === 0 && existingItem.hsn_code?.trim()) {
          hsnHist.push({ effectiveFrom: baseEff, hsnCode: existingItem.hsn_code.trim() });
        }
        hsnHist = hsnHist.filter((h) => h.effectiveFrom !== d.effectiveFrom);
        hsnHist.push({ effectiveFrom: d.effectiveFrom, hsnCode: nextHsn });
        hsnHist.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
      }
      await db
        .update(inventoryItems)
        .set({
          gst_rate: d.gstRate.toFixed(2),
          gst_rate_history: JSON.stringify(gstHist),
          hsn_code: nextHsn,
          ...(nextHsn ? { hsn_history: JSON.stringify(hsnHist) } : {}),
          effective_from: d.effectiveFrom,
        })
        .where(and(eq(inventoryItems.tenant_id, d.tenantId), eq(inventoryItems.id, d.id)));
    } else {
      await db
        .update(chartOfAccounts)
        .set({
          gst_applicable: d.gstRate > 0,
          gst_rate: d.gstRate.toFixed(2),
          hsn_sac_code: d.hsnSac.trim(),
          effective_from: d.effectiveFrom,
        })
        .where(and(eq(chartOfAccounts.tenant_id, d.tenantId), eq(chartOfAccounts.id, d.id)));
    }
    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      actorUserId: user.id,
      actorEmail: user.email || undefined,
      action: "GST_RATE_UPDATED",
      resourceType: d.kind === "STOCK_ITEM" ? "INVENTORY_ITEM" : "ACCOUNT",
      resourceId: d.id,
      summary: `${d.kind} GST rate updated to ${d.gstRate.toFixed(2)}% (HSN/SAC ${d.hsnSac.trim() || "—"}, w.e.f. ${d.effectiveFrom})`,
      after: { gstRate: d.gstRate, hsnSac: d.hsnSac.trim(), effectiveFrom: d.effectiveFrom },
    });
    return NextResponse.json({ ok: true });
  }

  if (d.action === "update_uqc") {
    await db
      .update(unitMasters)
      .set({ uqc_code: d.uqcCode.trim().toUpperCase() })
      .where(and(eq(unitMasters.tenant_id, d.tenantId), eq(unitMasters.id, d.unitId)));
    return NextResponse.json({ ok: true });
  }

  if (d.action === "update_voucher_audit") {
    const updated = await updateVoucherAuditState(d.tenantId, d.voucherIds, {
      auditStatus: d.auditStatus,
      auditNote: d.auditNote,
      isManuallySampled: d.isManuallySampled,
    });
    return NextResponse.json({ ok: true, updated });
  }

  if (d.action === "update_voucher_status") {
    if (access.role !== "MASTER_ADMIN" && !access.permissions.canAlter && !access.permissions.canPost) {
      return NextResponse.json({ error: "RBAC: Alter/Post rights required to change voucher status." }, { status: 403 });
    }
    const [existingV] = await db
      .select({
        id: vouchers.id,
        entity_id: vouchers.entity_id,
        voucher_number: vouchers.voucher_number,
        voucher_type: vouchers.voucher_type,
        party_name: vouchers.party_name,
        posting_date: vouchers.posting_date,
        status: vouchers.status,
        currency_code: vouchers.currency_code,
        exchange_rate: vouchers.exchange_rate,
      })
      .from(vouchers)
      .where(and(eq(vouchers.tenant_id, d.tenantId), eq(vouchers.id, d.voucherId)))
      .limit(1);
    if (!existingV) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
    if (access.permissions.entityId && access.permissions.entityId !== existingV.entity_id) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

    if (d.status !== undefined || d.effectiveDate !== undefined) {
      const [entRow] = await db
        .select({ name: entities.name, feature_flags: entities.feature_flags, is_gst_registered: entities.is_gst_registered })
        .from(entities)
        .where(and(eq(entities.id, existingV.entity_id), eq(entities.tenant_id, d.tenantId)))
        .limit(1);
      if (entRow) {
        const ef = parseEntityFeatures(entRow.feature_flags, entRow.is_gst_registered);
        if (ef.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) && existingV.posting_date <= ef.booksLockedUntil) {
          return NextResponse.json(
            { error: `SAP OB52 Period Lock: Books for ${entRow.name} are frozen up to ${ef.booksLockedUntil}. Unlock in OB52 before altering ${existingV.voucher_number}.` },
            { status: 403 }
          );
        }
      }
    }

    if (d.status === "POSTED" && existingV.status !== "POSTED") {
      const jlRows = await db
        .select({ debit: journalLines.debit, credit: journalLines.credit })
        .from(journalLines)
        .where(and(eq(journalLines.tenant_id, d.tenantId), eq(journalLines.voucher_id, existingV.id)));
      const totalDr = Number(jlRows.reduce((s, l) => s + Number(l.debit || 0), 0).toFixed(2));
      const totalCr = Number(jlRows.reduce((s, l) => s + Number(l.credit || 0), 0).toFixed(2));
      const isInvOnly = ["STOCK_JOURNAL", "PHYSICAL_STOCK", "PURCHASE_ORDER", "SALES_ORDER"].includes(existingV.voucher_type);
      if (
        (!isInvOnly && existingV.voucher_type !== "MANUFACTURING" && (jlRows.length === 0 || totalDr <= 0 || Math.abs(totalDr - totalCr) > 0.01)) ||
        (jlRows.length > 0 && Math.abs(totalDr - totalCr) > 0.01)
      ) {
        return NextResponse.json(
          { error: `Cannot POST voucher ${existingV.voucher_number}: double-entry imbalance (Dr ₹${totalDr.toFixed(2)} ≠ Cr ₹${totalCr.toFixed(2)}).` },
          { status: 400 }
        );
      }
    }

    const setObj: Partial<typeof vouchers.$inferInsert> = {
      altered_by: user.email || user.id,
      altered_on: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
    };
    if (d.status !== undefined) setObj.status = d.status;
    if (d.effectiveDate !== undefined) setObj.effective_date = d.effectiveDate;
    if (d.gstFilingStatus !== undefined) setObj.gst_filing_status = d.gstFilingStatus;
    if (d.gstArnNo !== undefined) setObj.gst_arn_no = d.gstArnNo;
    if (d.ewayBillNo !== undefined) setObj.eway_bill_no = d.ewayBillNo;
    if (d.ewayPartBUpdated !== undefined) setObj.eway_part_b_updated = d.ewayPartBUpdated;
    if (d.ewayValidUntil !== undefined) setObj.eway_valid_until = d.ewayValidUntil;
    if (d.vehicleNo !== undefined) setObj.vehicle_no = d.vehicleNo;
    if (d.transporterId !== undefined) setObj.transporter_id = d.transporterId;
    await db.transaction(async (tx) => {
      await tx
        .update(vouchers)
        .set(setObj)
        .where(and(eq(vouchers.tenant_id, d.tenantId), eq(vouchers.id, d.voucherId)));

      // Keep inventory_movements and inventory_items.qty_on_hand synchronized when status crosses POSTED boundary
      if (d.status !== undefined && d.status !== existingV.status) {
        if (existingV.status === "POSTED" && d.status !== "POSTED") {
          const prevMovs = await tx
            .select()
            .from(inventoryMovements)
            .where(and(eq(inventoryMovements.voucher_id, existingV.id), eq(inventoryMovements.tenant_id, d.tenantId)));
          if (prevMovs.length > 0) {
            const touchedIds = Array.from(new Set(prevMovs.map((m) => m.item_id).filter(Boolean)));
            const itemRows = touchedIds.length
              ? await tx
                  .select({
                    id: inventoryItems.id,
                    name: inventoryItems.name,
                    unit: inventoryItems.unit,
                    extra_units: inventoryItems.extra_units,
                    conversion_numerator: inventoryItems.conversion_numerator,
                    conversion_denominator: inventoryItems.conversion_denominator,
                    qty_on_hand: inventoryItems.qty_on_hand,
                    avg_cost: inventoryItems.avg_cost,
                  })
                  .from(inventoryItems)
                  .where(and(eq(inventoryItems.tenant_id, d.tenantId), inArray(inventoryItems.id, touchedIds)))
              : [];
            const itemMap = new Map(itemRows.map((im) => [im.id, im]));
            const histLines = touchedIds.length
              ? await tx
                  .select({
                    item_name: voucherInventoryLines.item_name,
                    qty: voucherInventoryLines.qty,
                    unit_code: voucherInventoryLines.unit_code,
                    alt_qty: voucherInventoryLines.alt_qty,
                    alt_unit_code: voucherInventoryLines.alt_unit_code,
                  })
                  .from(voucherInventoryLines)
                  .where(and(eq(voucherInventoryLines.tenant_id, d.tenantId), inArray(voucherInventoryLines.item_id, touchedIds)))
                  .limit(2000)
              : [];
            const deltaByItem = new Map<string, number>();
            const inwardReversedIds = new Set<string>();
            for (const pm of prevMovs) {
              if (!pm.item_id) continue;
              if (pm.movement_type === "PHYSICAL_ADJUST") {
                const physDiff = Number(pm.batch_phys_diff || 0);
                if (Math.abs(physDiff) > 0.00001) {
                  deltaByItem.set(pm.item_id, (deltaByItem.get(pm.item_id) ?? 0) - physDiff);
                }
                continue;
              }
              const sign = pm.movement_type === "INWARD" ? -1 : pm.movement_type === "OUTWARD" ? 1 : 0;
              if (sign === 0) continue;
              if (pm.movement_type === "INWARD") inwardReversedIds.add(pm.item_id);
              const im = itemMap.get(pm.item_id);
              const extras = (() => {
                if (!im?.extra_units) return [] as string[];
                try { return JSON.parse(im.extra_units) as string[]; } catch { return [] as string[]; }
              })();
              const revQty = im
                ? resolveDualUnitDeduction({
                    qty: Number(pm.qty || 0),
                    entryUnit: pm.unit_code || im.unit || "PCS",
                    explicitAltQty: Number(pm.alt_qty || 0),
                    explicitAltUnit: pm.alt_unit_code || "",
                    baseUnit: im.unit || pm.unit_code || "PCS",
                    configuredExtraUnits: extras,
                    configuredNum: Number(im.conversion_numerator || 1),
                    configuredDen: Number(im.conversion_denominator || 1),
                    historicalLines: histLines,
                    itemName: im.name,
                  }).baseQty
                : Number(pm.qty || 0);
              deltaByItem.set(pm.item_id, (deltaByItem.get(pm.item_id) ?? 0) + sign * revQty);
            }
            await tx
              .delete(inventoryMovements)
              .where(and(eq(inventoryMovements.voucher_id, existingV.id), eq(inventoryMovements.tenant_id, d.tenantId)));
            for (const it of itemRows) {
              const delta = deltaByItem.get(it.id) ?? 0;
              let nextAvg = Number(it.avg_cost || 0);
              if (inwardReversedIds.has(it.id)) {
                const extras = (() => {
                  if (!it.extra_units) return [] as string[];
                  try { return JSON.parse(it.extra_units) as string[]; } catch { return [] as string[]; }
                })();
                const remInwards = await tx
                  .select({
                    qty: inventoryMovements.qty,
                    unit_code: inventoryMovements.unit_code,
                    alt_qty: inventoryMovements.alt_qty,
                    alt_unit_code: inventoryMovements.alt_unit_code,
                    total_value: inventoryMovements.total_value,
                    unit_cost: inventoryMovements.unit_cost,
                  })
                  .from(inventoryMovements)
                  .where(
                    and(
                      eq(inventoryMovements.tenant_id, d.tenantId),
                      eq(inventoryMovements.item_id, it.id),
                      eq(inventoryMovements.movement_type, "INWARD")
                    )
                  );
                let sumQ = 0;
                let sumV = 0;
                for (const r of remInwards) {
                  const baseQ = resolveDualUnitDeduction({
                    qty: Math.max(0, Number(r.qty || 0)),
                    entryUnit: r.unit_code || it.unit || "PCS",
                    explicitAltQty: Number(r.alt_qty || 0),
                    explicitAltUnit: r.alt_unit_code || "",
                    baseUnit: it.unit || r.unit_code || "PCS",
                    configuredExtraUnits: extras,
                    configuredNum: Number(it.conversion_numerator || 1),
                    configuredDen: Number(it.conversion_denominator || 1),
                    historicalLines: histLines,
                    itemName: it.name,
                  }).baseQty;
                  const tv = Math.abs(Number(r.total_value || 0));
                  sumQ += baseQ;
                  sumV += tv > 0 ? tv : baseQ * Math.max(0, Number(r.unit_cost || 0));
                }
                if (sumQ > 0 && sumV > 0) nextAvg = sumV / sumQ;
              }
              if (Math.abs(delta) > 0.00001 || inwardReversedIds.has(it.id)) {
                await tx
                  .update(inventoryItems)
                  .set({
                    qty_on_hand: (Number(it.qty_on_hand || 0) + delta).toFixed(4),
                    ...(inwardReversedIds.has(it.id) ? { avg_cost: Math.max(0, nextAvg).toFixed(4) } : {}),
                  })
                  .where(and(eq(inventoryItems.id, it.id), eq(inventoryItems.tenant_id, d.tenantId)));
              }
            }
          }
        } else if (existingV.status !== "POSTED" && d.status === "POSTED") {
          const storedLines = await tx
            .select()
            .from(voucherInventoryLines)
            .where(and(eq(voucherInventoryLines.voucher_id, existingV.id), eq(voucherInventoryLines.tenant_id, d.tenantId)));
          const linkedIds = Array.from(new Set(storedLines.map((l) => l.item_id).filter((id): id is string => Boolean(id))));
          if (linkedIds.length > 0) {
            const itemRows = await tx
              .select({
                id: inventoryItems.id,
                name: inventoryItems.name,
                unit: inventoryItems.unit,
                extra_units: inventoryItems.extra_units,
                conversion_numerator: inventoryItems.conversion_numerator,
                conversion_denominator: inventoryItems.conversion_denominator,
                qty_on_hand: inventoryItems.qty_on_hand,
                avg_cost: inventoryItems.avg_cost,
              })
              .from(inventoryItems)
              .where(and(eq(inventoryItems.tenant_id, d.tenantId), inArray(inventoryItems.id, linkedIds)));
            const itemMap = new Map(itemRows.map((im) => [im.id, im]));
            const histLines = await tx
              .select({
                item_name: voucherInventoryLines.item_name,
                qty: voucherInventoryLines.qty,
                unit_code: voucherInventoryLines.unit_code,
                alt_qty: voucherInventoryLines.alt_qty,
                alt_unit_code: voucherInventoryLines.alt_unit_code,
              })
              .from(voucherInventoryLines)
              .where(and(eq(voucherInventoryLines.tenant_id, d.tenantId), inArray(voucherInventoryLines.item_id, linkedIds)))
              .limit(2000);
            const defaultDir =
              existingV.voucher_type === "PURCHASE" || existingV.voucher_type === "CREDIT_NOTE"
                ? "IN"
                : existingV.voucher_type === "PHYSICAL_STOCK"
                  ? "PHYS"
                  : "OUT";
            const deltaByItem = new Map<string, number>();
            for (const sl of storedLines) {
              if (!sl.item_id) continue;
              const im = itemMap.get(sl.item_id);
              if (!im) continue;
              const dir =
                existingV.voucher_type === "STOCK_JOURNAL" ||
                existingV.voucher_type === "MANUFACTURING" ||
                existingV.voucher_type === "CREDIT_NOTE" ||
                existingV.voucher_type === "DEBIT_NOTE"
                  ? sl.entry_direction || defaultDir
                  : defaultDir;
              if (dir === "NONE") continue;
              const extras = (() => {
                if (!im.extra_units) return [] as string[];
                try { return JSON.parse(im.extra_units) as string[]; } catch { return [] as string[]; }
              })();
              const fwd = resolveDualUnitDeduction({
                qty: Number(sl.qty || 0),
                entryUnit: sl.unit_code || im.unit || "PCS",
                explicitAltQty: Number(sl.alt_qty || 0),
                explicitAltUnit: sl.alt_unit_code || "",
                baseUnit: im.unit || sl.unit_code || "PCS",
                configuredExtraUnits: extras,
                configuredNum: Number(im.conversion_numerator || 1),
                configuredDen: Number(im.conversion_denominator || 1),
                historicalLines: histLines,
                itemName: im.name,
              });
              const physDiff = dir === "PHYS" ? Number((fwd.baseQty - Number(im.qty_on_hand || 0)).toFixed(4)) : 0;
              const sign = dir === "IN" ? 1 : dir === "OUT" ? -1 : 0;
              if (dir === "PHYS") {
                deltaByItem.set(sl.item_id, (deltaByItem.get(sl.item_id) ?? 0) + physDiff);
              } else if (sign !== 0) {
                deltaByItem.set(sl.item_id, (deltaByItem.get(sl.item_id) ?? 0) + sign * fwd.baseQty);
              }
              const uCode = (sl.unit_code || im.unit || "PCS").trim().toUpperCase();
              const fxForCost = Number(sl.exchange_rate || existingV.exchange_rate || 1) || 1;
              const isFx = (sl.currency_code || existingV.currency_code || "INR").toUpperCase() !== "INR" && fxForCost > 0;
              const isSalesReturnIn = existingV.voucher_type === "CREDIT_NOTE" && dir === "IN";
              const itemAvg = Number(im.avg_cost || 0);
              const rawEffCost =
                fwd.baseQty > 0 && Math.abs(Number(sl.taxable_amount || 0)) > 0
                  ? Math.abs(Number(sl.taxable_amount || 0)) / fwd.baseQty
                  : (() => {
                      const rawInr = isFx ? Number(sl.rate || 0) * fxForCost : Number(sl.rate || 0);
                      return fwd.factorUsed > 0 ? rawInr / fwd.factorUsed : rawInr;
                    })();
              const effCost = isSalesReturnIn && itemAvg > 0 ? itemAvg : rawEffCost;
              await tx.insert(inventoryMovements).values({
                tenant_id: d.tenantId,
                entity_id: existingV.entity_id,
                item_id: sl.item_id,
                voucher_id: existingV.id,
                godown_name: sl.godown_name || "Main Location",
                destination_godown_name: sl.destination_godown_name || "",
                batch_name: sl.batch_name || "Primary Batch",
                movement_type: dir === "PHYS" ? "PHYSICAL_ADJUST" : dir === "IN" ? "INWARD" : "OUTWARD",
                unit_code: uCode,
                qty: Number(sl.qty || 0).toFixed(4),
                alt_qty: fwd.resolvedAltQty.toFixed(4),
                alt_unit_code: fwd.resolvedAltUnit,
                batch_phys_diff: physDiff.toFixed(4),
                unit_quantities: JSON.stringify({
                  [uCode]: Number(sl.qty || 0),
                  ...(fwd.resolvedAltUnit && fwd.resolvedAltQty > 0
                    ? { [fwd.resolvedAltUnit]: fwd.resolvedAltQty }
                    : {}),
                }),
                unit_cost: Math.max(0, effCost).toFixed(4),
                rate_unit_code: (im.unit || sl.rate_unit_code || uCode).trim().toUpperCase(),
                total_value: (
                  isSalesReturnIn && itemAvg > 0 && fwd.baseQty > 0
                    ? fwd.baseQty * itemAvg
                    : Math.abs(Number(sl.taxable_amount || 0))
                ).toFixed(2),
                currency_code: (sl.currency_code || existingV.currency_code || "INR").toUpperCase(),
                exchange_rate: Number(sl.exchange_rate || existingV.exchange_rate || 1).toFixed(6),
                forex_amount: Number(sl.forex_amount || 0).toFixed(4),
                assessable_value: Number(sl.assessable_value || 0).toFixed(2),
                movement_date: existingV.posting_date,
                reference_note: `${existingV.voucher_number}${existingV.party_name ? ` — ${existingV.party_name}` : ""}`,
              });
            }
            for (const it of itemRows) {
              const delta = deltaByItem.get(it.id) ?? 0;
              if (Math.abs(delta) > 0.00001) {
                await tx
                  .update(inventoryItems)
                  .set({ qty_on_hand: (Number(it.qty_on_hand || 0) + delta).toFixed(4), is_unit_locked: true })
                  .where(and(eq(inventoryItems.id, it.id), eq(inventoryItems.tenant_id, d.tenantId)));
              }
            }
          }
        }
      }
    });
    if (d.status !== undefined && d.status !== existingV.status) {
      await appendTamperEvidentAuditLog({
        tenantId: d.tenantId,
        entityId: existingV.entity_id,
        actorUserId: user.id,
        actorEmail: user.email || undefined,
        action: d.status === "CANCELLED" ? "VOUCHER_CANCELLED" : existingV.status === "CANCELLED" && d.status === "POSTED" ? "VOUCHER_RESTORED" : "VOUCHER_STATUS_CHANGED",
        resourceType: "VOUCHER",
        resourceId: existingV.id,
        voucherNumber: existingV.voucher_number,
        partyName: existingV.party_name || "",
        summary: `${existingV.voucher_number} status ${existingV.status} → ${d.status}`,
        before: { status: existingV.status, voucherNumber: existingV.voucher_number, partyName: existingV.party_name || "" },
        after: { status: d.status, voucherNumber: existingV.voucher_number, partyName: existingV.party_name || "" },
      });
    }
    return NextResponse.json({ ok: true });
  }

  if (d.action === "update_challan") {
    await db
      .update(bankAllocations)
      .set({
        cpin: d.cpin.trim(),
        cin: d.cin.trim(),
        utr_ref: d.brnUtr.trim(),
        bankers_date: d.bankersDate.trim(),
      })
      .where(and(eq(bankAllocations.tenant_id, d.tenantId), eq(bankAllocations.id, d.bankAllocId)));
    return NextResponse.json({ ok: true });
  }

  if (d.action === "duplicate_voucher") {
    if (!access.permissions.canCreate && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "RBAC: create permission denied" }, { status: 403 });
    }
    const created = await duplicateVoucherById(d.tenantId, d.voucherId, user.email || user.id);
    if (!created) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
    return NextResponse.json({ ok: true, voucher: created });
  }

  if (d.action === "mark_period_filed") {
    await db
      .update(vouchers)
      .set({
        gst_filing_status: "FILED",
        gst_arn_no: d.arnNo.trim(),
      })
      .where(and(eq(vouchers.tenant_id, d.tenantId), inArray(vouchers.id, d.voucherIds)));
    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      actorUserId: user.id,
      actorEmail: user.email || undefined,
      action: "GST_PERIOD_MARKED_FILED",
      resourceType: "VOUCHER_BATCH",
      resourceId: d.voucherIds[0],
      summary: `Marked ${d.voucherIds.length} voucher(s) as GST FILED (ARN: ${d.arnNo.trim() || "—"})`,
      after: { count: d.voucherIds.length, arnNo: d.arnNo.trim() },
    });
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
}
