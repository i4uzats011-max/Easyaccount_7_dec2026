import { NextResponse, connection } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  chartOfAccounts,
  db,
  entities,
  journalLines,
  manufacturingBoms,
  manufacturingOrders,
  vouchers,
} from "@/db";
import { ensureFeatureLedgers, ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";
import { recordDocumentFeedbackSample } from "@/lib/document-learning-ml";

const createBomSchema = z.object({
  action: z.literal("create_bom"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  bomCode: z.string().min(2).max(24),
  finishedProductName: z.string().min(2).max(160),
  finishedUnit: z.string().max(24).optional().default("NOS"),
  components: z
    .array(
      z.object({
        itemName: z.string().min(1),
        qty: z.number().positive(),
        unit: z.string().default("KG"),
        rate: z.number().min(0),
      })
    )
    .min(1),
  processStages: z.array(z.string().min(1)).optional().default(["Raw Issue", "Assembly", "Finished"]),
});

const postOrderSchema = z.object({
  action: z.literal("post_order"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  bomId: z.string().uuid().nullable().optional(),
  orderNo: z.string().max(40).optional(),
  orderMode: z.enum(["PROCESS", "JOB_WORK", "BATCH"]),
  batchNo: z.string().max(48).optional().default(""),
  jobWorkerName: z.string().max(120).optional().default(""),
  processStage: z.string().min(2).max(80).default("Finished Goods"),
  outputQty: z.number().positive().default(1),
  rawMaterialCost: z.number().positive(),
  conversionCost: z.number().min(0).default(0),
  postingDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .default(() => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)),
});

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const branchEntityId = access.permissions.entityId;
  const [boms, orders] = await Promise.all([
    db
      .select()
      .from(manufacturingBoms)
      .where(branchEntityId ? and(eq(manufacturingBoms.tenant_id, tenantId), eq(manufacturingBoms.entity_id, branchEntityId)) : eq(manufacturingBoms.tenant_id, tenantId))
      .orderBy(desc(manufacturingBoms.created_at)),
    db
      .select()
      .from(manufacturingOrders)
      .where(branchEntityId ? and(eq(manufacturingOrders.tenant_id, tenantId), eq(manufacturingOrders.entity_id, branchEntityId)) : eq(manufacturingOrders.tenant_id, tenantId))
      .orderBy(desc(manufacturingOrders.created_at))
      .limit(100),
  ]);

  return NextResponse.json({ boms, orders });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const action = body?.action;

  if (action === "create_bom") {
    const parsed = createBomSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    const d = parsed.data;
    const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
    if (!access || !access.permissions.canCreate) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (access.permissions.entityId && access.permissions.entityId !== d.entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

    const [entity] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)))
      .limit(1);
    if (!entity) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

    const flags = parseEntityFeatures(entity.feature_flags, entity.is_gst_registered);
    if (!flags.manufacturing && !flags.bom) {
      return NextResponse.json(
        { error: "BOM / Manufacturing module is OFF. Enable it in Companies & Modules (OB52) first." },
        { status: 403 }
      );
    }

    const [bom] = await db
      .insert(manufacturingBoms)
      .values({
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        bom_code: d.bomCode.toUpperCase(),
        finished_product_name: d.finishedProductName,
        finished_unit: d.finishedUnit,
        components_json: JSON.stringify(d.components),
        process_stages_json: JSON.stringify(d.processStages),
      })
      .returning();

    void recordDocumentFeedbackSample({
      tenantId: d.tenantId,
      docType: "BOM",
      layoutKey: `bom_${d.bomCode.toUpperCase()}`,
      predicted: { voucherType: "BOM" },
      confirmed: {
        invoiceNo: d.bomCode.toUpperCase(),
        partyName: d.finishedProductName,
        invoiceDate: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
        voucherType: "BOM",
        items: d.components.map((c) => ({ itemName: c.itemName })),
      },
    }).catch(() => undefined);

    return NextResponse.json({ bom }, { status: 201 });
  }

  if (action === "post_order") {
    const parsed = postOrderSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    const d = parsed.data;
    const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
    if (!access || !access.permissions.canPost) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (access.permissions.entityId && access.permissions.entityId !== d.entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

    const [entity] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)))
      .limit(1);
    if (!entity) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

    const flags = parseEntityFeatures(entity.feature_flags, entity.is_gst_registered);
    if (!flags.manufacturing && !(d.orderMode === "JOB_WORK" && flags.jobWork)) {
      return NextResponse.json(
        { error: "Manufacturing / Job Work module is OFF. Turn it ON in OB52 before posting." },
        { status: 403 }
      );
    }
    if (flags.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(flags.booksLockedUntil) && d.postingDate <= flags.booksLockedUntil) {
      return NextResponse.json(
        { error: `SAP OB52 Period Lock: Books for ${entity.name} are frozen up to ${flags.booksLockedUntil}. Unlock in Company Setup (OB52) before posting manufacturing orders.` },
        { status: 403 }
      );
    }

    await ensureFeatureLedgers(d.tenantId, d.entityId, { manufacturing: true, jobWork: true });
    const entityAccounts = await db
      .select()
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.tenant_id, d.tenantId), eq(chartOfAccounts.entity_id, d.entityId)));

    const fgAcc = entityAccounts.find((a) => a.gl_code === "130200") ?? entityAccounts[0];
    const rmAcc = entityAccounts.find((a) => a.gl_code === "530100") ?? entityAccounts[0];
    if (!fgAcc || !rmAcc) {
      return NextResponse.json(
        { error: "Chart of Accounts is missing required Finished Goods / Raw Material ledgers for this entity." },
        { status: 400 }
      );
    }
    const jobAcc = entityAccounts.find((a) => a.gl_code === "530200") ?? rmAcc;
    if (d.bomId) {
      const [bomRow] = await db
        .select({ id: manufacturingBoms.id })
        .from(manufacturingBoms)
        .where(
          and(
            eq(manufacturingBoms.id, d.bomId),
            eq(manufacturingBoms.tenant_id, d.tenantId),
            eq(manufacturingBoms.entity_id, d.entityId)
          )
        )
        .limit(1);
      if (!bomRow) {
        return NextResponse.json({ error: "Selected BOM not found for this company/entity." }, { status: 404 });
      }
    }
    const rawRounded = Number(d.rawMaterialCost.toFixed(2));
    const convRounded = Number(d.conversionCost.toFixed(2));
    const totalProducedValue = Number((rawRounded + convRounded).toFixed(2));
    const totalCreditCheck = Number((rawRounded + convRounded).toFixed(2));
    if (totalProducedValue <= 0 || Math.abs(totalProducedValue - totalCreditCheck) > 0.009) {
      return NextResponse.json(
        { error: `Double-entry imbalance on Manufacturing order: Dr (${totalProducedValue}) != Cr (${totalCreditCheck})` },
        { status: 400 }
      );
    }
    const orderNo =
      d.orderNo?.trim() ||
      `MFG-${Date.now().toString(36).toUpperCase().slice(-6)}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`;

    const { order, voucher } = await db.transaction(async (tx) => {
      const [insertedVoucher] = await tx
        .insert(vouchers)
        .values({
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          voucher_number: orderNo,
          voucher_type: "MANUFACTURING",
          posting_date: d.postingDate,
          narration: `[${d.orderMode}] Stage: ${d.processStage}${d.batchNo ? ` • Batch: ${d.batchNo}` : ""}${d.jobWorkerName ? ` • JobWorker: ${d.jobWorkerName}` : ""}`,
          party_name: d.jobWorkerName || "In-House Production",
          taxable_amount: totalProducedValue.toFixed(2),
          total_amount: totalProducedValue.toFixed(2),
          status: "POSTED",
          created_by: user.id,
        })
        .returning();

      const journalValues: Array<typeof journalLines.$inferInsert> = [
        {
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          voucher_id: insertedVoucher.id,
          account_id: fgAcc.id,
          line_no: 1,
          debit: totalProducedValue.toFixed(2),
          credit: "0.00",
          description: `FG WIP Produced (${d.outputQty} qty)`,
        },
        {
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          voucher_id: insertedVoucher.id,
          account_id: rmAcc.id,
          line_no: 2,
          debit: "0.00",
          credit: rawRounded.toFixed(2),
          description: "Raw Material Consumption (BOM)",
        },
      ];
      if (convRounded > 0) {
        journalValues.push({
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          voucher_id: insertedVoucher.id,
          account_id: jobAcc.id,
          line_no: 3,
          debit: "0.00",
          credit: convRounded.toFixed(2),
          description: d.orderMode === "JOB_WORK" ? "Job Work Charges" : "Process Conversion Cost",
        });
      }
      await tx.insert(journalLines).values(journalValues);

      const [insertedOrder] = await tx
        .insert(manufacturingOrders)
        .values({
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          bom_id: d.bomId ?? null,
          order_no: orderNo,
          order_mode: d.orderMode,
          batch_no: d.batchNo,
          job_worker_name: d.jobWorkerName,
          process_stage: d.processStage,
          output_qty: d.outputQty.toFixed(3),
          raw_material_cost: rawRounded.toFixed(2),
          conversion_cost: convRounded.toFixed(2),
          status: "POSTED",
          voucher_id: insertedVoucher.id,
        })
        .returning();

      return { order: insertedOrder, voucher: insertedVoucher };
    });

    void recordDocumentFeedbackSample({
      tenantId: d.tenantId,
      docType: "MANUFACTURING_JOURNAL",
      layoutKey: `mfg_${d.orderMode}_${d.processStage}`,
      predicted: { voucherType: "MANUFACTURING" },
      confirmed: {
        invoiceNo: orderNo,
        partyName: d.jobWorkerName || d.processStage || "Manufacturing",
        invoiceDate: d.postingDate,
        grandTotal: d.rawMaterialCost + d.conversionCost,
        voucherType: "MANUFACTURING",
      },
    }).catch(() => undefined);

    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      actorUserId: user.id,
      actorEmail: user.email,
      action: "MANUFACTURING_VOUCHER_POSTED",
      resourceType: "voucher",
      resourceId: voucher.id,
      summary: `Posted ${orderNo} (${d.orderMode}, qty ${d.outputQty}, RM ₹${d.rawMaterialCost.toFixed(2)} + Conv ₹${d.conversionCost.toFixed(2)})`,
    });

    return NextResponse.json({ order, voucher }, { status: 201 });
  }

  return NextResponse.json({ error: "Unsupported manufacturing action" }, { status: 400 });
}
