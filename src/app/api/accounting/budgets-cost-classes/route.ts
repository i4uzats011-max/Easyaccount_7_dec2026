import { NextResponse, connection } from "next/server";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  chartOfAccounts,
  companyBudgets,
  costCategories,
  costCenterClasses,
  costCenters,
  db,
  entities,
  journalLines,
  vouchers,
} from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create_budget"),
    tenantId: z.string().uuid(),
    entityId: z.string().uuid().nullable().optional(),
    name: z.string().min(1).max(100),
    fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    targetType: z.enum(["GROUP", "LEDGER"]),
    targetName: z.string().min(1).max(120),
    budgetAmount: z.number().positive(),
    alertThresholdPct: z.number().min(10).max(200).default(90),
    notes: z.string().max(300).default(""),
  }),
  z.object({
    action: z.literal("create_cost_category"),
    tenantId: z.string().uuid(),
    entityId: z.string().uuid().nullable().optional(),
    name: z.string().min(1).max(80),
    allocateRevenue: z.boolean().default(true),
    allocateNonRevenue: z.boolean().default(false),
  }),
  z.object({
    action: z.literal("create_cost_center"),
    tenantId: z.string().uuid(),
    entityId: z.string().uuid(),
    code: z.string().min(1).max(24),
    name: z.string().min(1).max(80),
    department: z.string().min(1).max(60).default("Operations"),
  }),
  z.object({
    action: z.literal("create_cost_center_class"),
    tenantId: z.string().uuid(),
    entityId: z.string().uuid().nullable().optional(),
    className: z.string().min(1).max(80),
    categoryName: z.string().min(1).max(80).default("Primary Cost Category"),
    allocations: z
      .array(
        z.object({
          costCenterId: z.string().optional(),
          costCenterName: z.string().min(1).max(80),
          pct: z.number().positive().max(100),
        })
      )
      .min(1),
  }),
]);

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

  await ensureErpSchemaReady();

  const scopeEntityId = access.permissions.entityId || (entityId && entityId !== "ALL" ? entityId : null);
  const [budgetRows, catRows, classRows, ccRows, accRows] = await Promise.all([
    db.select().from(companyBudgets).where(eq(companyBudgets.tenant_id, tenantId)).orderBy(asc(companyBudgets.name)),
    db.select().from(costCategories).where(eq(costCategories.tenant_id, tenantId)).orderBy(asc(costCategories.name)),
    db.select().from(costCenterClasses).where(eq(costCenterClasses.tenant_id, tenantId)).orderBy(asc(costCenterClasses.class_name)),
    db.select().from(costCenters).where(eq(costCenters.tenant_id, tenantId)).orderBy(asc(costCenters.name)),
    db.select().from(chartOfAccounts).where(eq(chartOfAccounts.tenant_id, tenantId)),
  ]);

  const accById = new Map(accRows.map((a) => [a.id, a]));
  const scopedBudgets = scopeEntityId
    ? budgetRows.filter((b) => !b.entity_id || b.entity_id === scopeEntityId)
    : budgetRows;

  // Compute each budget's actuals via indexed PostgreSQL SUM (avoids loading 185k+ journal_lines into RAM)
  const enrichedBudgets = await Promise.all(
    scopedBudgets.map(async (b) => {
      const targetLower = b.target_name.trim().toLowerCase();
      const matchingAccIds = accRows
        .filter((acc) =>
          b.target_type === "LEDGER"
            ? acc.name.trim().toLowerCase() === targetLower
            : (acc.parent_group_name || "").trim().toLowerCase() === targetLower ||
              (acc.sub_group || "").trim().toLowerCase() === targetLower ||
              acc.account_group.trim().toLowerCase() === targetLower
        )
        .map((a) => a.id);

      let actual = 0;
      if (matchingAccIds.length > 0) {
        const effEntityId = b.entity_id || scopeEntityId;
        const agg = await db
          .select({
            accountId: journalLines.account_id,
            dr: sql<string>`COALESCE(SUM(${journalLines.debit}), 0)::numeric(18,2)`,
            cr: sql<string>`COALESCE(SUM(${journalLines.credit}), 0)::numeric(18,2)`,
          })
          .from(journalLines)
          .innerJoin(vouchers, eq(journalLines.voucher_id, vouchers.id))
          .where(
            and(
              eq(journalLines.tenant_id, tenantId),
              eq(vouchers.status, "POSTED"),
              sql`${vouchers.posting_date} >= ${b.from_date}`,
              sql`${vouchers.posting_date} <= ${b.to_date}`,
              ...(effEntityId ? [eq(vouchers.entity_id, effEntityId)] : []),
              sql`${journalLines.account_id} = ANY(${matchingAccIds}::uuid[])`
            )
          )
          .groupBy(journalLines.account_id);

        for (const r of agg) {
          const acc = accById.get(r.accountId);
          if (!acc) continue;
          const dr = Number(r.dr || 0);
          const cr = Number(r.cr || 0);
          actual +=
            acc.account_group === "REVENUE" ||
            acc.account_group === "LIABILITY" ||
            acc.account_group === "EQUITY"
              ? cr - dr
              : dr - cr;
        }
      }
      const budgetAmt = Number(b.budget_amount || 0);
      const actualRounded = Number(actual.toFixed(2));
      const variance = Number((budgetAmt - actualRounded).toFixed(2));
      const utilPct = budgetAmt > 0 ? Number(((actualRounded / budgetAmt) * 100).toFixed(1)) : 0;
      const threshold = Number(b.alert_threshold_pct || 90);
      const status =
        utilPct > 100 ? "EXCEEDED" : utilPct >= threshold ? "NEAR_LIMIT" : "ON_TRACK";
      return {
        ...b,
        budgetAmountNum: budgetAmt,
        actualAmount: actualRounded,
        varianceAmount: variance,
        utilizationPct: utilPct,
        status,
      };
    })
  );

  const groupNames = Array.from(
    new Set(
      accRows
        .flatMap((a) => [a.parent_group_name, a.sub_group, a.account_group])
        .map((s) => (s || "").trim())
        .filter(Boolean)
    )
  ).sort();
  const ledgerNames = Array.from(new Set(accRows.map((a) => a.name.trim()).filter(Boolean))).sort();

  const scopedCatRows = scopeEntityId
    ? catRows.filter((c) => !c.entity_id || c.entity_id === scopeEntityId)
    : catRows;
  const scopedClassRows = scopeEntityId
    ? classRows.filter((c) => !c.entity_id || c.entity_id === scopeEntityId)
    : classRows;
  const parsedClasses = scopedClassRows.map((c) => {
    let allocations: Array<{ costCenterId?: string; costCenterName: string; pct: number }> = [];
    try {
      const p = JSON.parse(c.allocations_json);
      if (Array.isArray(p)) allocations = p;
    } catch {
      allocations = [];
    }
    return { ...c, allocations };
  });

  return NextResponse.json({
    ok: true,
    budgets: enrichedBudgets,
    costCategories: scopedCatRows,
    costCenters: scopeEntityId ? ccRows.filter((c) => c.entity_id === scopeEntityId) : ccRows,
    costCenterClasses: parsedClasses,
    groupNames,
    ledgerNames,
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || (!access.permissions.canPost && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json({ error: "RBAC: permission denied" }, { status: 403 });
  }
  if (access.permissions.entityId && (!d.entityId || access.permissions.entityId !== d.entityId)) {
    return NextResponse.json({ error: "RBAC: user restricted to their assigned branch" }, { status: 403 });
  }

  await ensureErpSchemaReady();

  const entRows = await db
    .select({ id: entities.id, feature_flags: entities.feature_flags, is_gst_registered: entities.is_gst_registered })
    .from(entities)
    .where(eq(entities.tenant_id, d.tenantId));
  const moduleEnabled = entRows.some((e) => {
    const f = parseEntityFeatures(e.feature_flags, e.is_gst_registered);
    return f.costingTracking || f.budgetControl;
  });
  if (!moduleEnabled) {
    return NextResponse.json(
      { error: "Module disabled: enable Costing or Budget Control in Company Modules first." },
      { status: 403 }
    );
  }

  if (d.action === "create_budget") {
    if (d.toDate < d.fromDate) {
      return NextResponse.json({ error: "Budget To Date must be on or after From Date." }, { status: 400 });
    }
    if (d.entityId && !entRows.some((e) => e.id === d.entityId)) {
      return NextResponse.json({ error: "Company not found in this workspace." }, { status: 404 });
    }
    const [row] = await db
      .insert(companyBudgets)
      .values({
        tenant_id: d.tenantId,
        entity_id: d.entityId ?? null,
        name: d.name.trim(),
        from_date: d.fromDate,
        to_date: d.toDate,
        target_type: d.targetType,
        target_name: d.targetName.trim(),
        budget_amount: d.budgetAmount.toFixed(2),
        alert_threshold_pct: d.alertThresholdPct.toFixed(2),
        notes: d.notes.trim(),
      })
      .returning();
    return NextResponse.json({ ok: true, budget: row }, { status: 201 });
  }

  if (d.action === "create_cost_category") {
    if (d.entityId && !entRows.some((e) => e.id === d.entityId)) {
      return NextResponse.json({ error: "Company not found in this workspace." }, { status: 404 });
    }
    const [row] = await db
      .insert(costCategories)
      .values({
        tenant_id: d.tenantId,
        entity_id: d.entityId ?? null,
        name: d.name.trim(),
        allocate_revenue: d.allocateRevenue,
        allocate_non_revenue: d.allocateNonRevenue,
      })
      .returning();
    return NextResponse.json({ ok: true, costCategory: row }, { status: 201 });
  }

  if (d.action === "create_cost_center") {
    if (!entRows.some((e) => e.id === d.entityId)) {
      return NextResponse.json({ error: "Company not found in this workspace." }, { status: 404 });
    }
    const [row] = await db
      .insert(costCenters)
      .values({
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        code: d.code.trim().toUpperCase(),
        name: d.name.trim(),
        department: d.department.trim(),
      })
      .returning();
    return NextResponse.json({ ok: true, costCenter: row }, { status: 201 });
  }

  if (d.entityId && !entRows.some((e) => e.id === d.entityId)) {
    return NextResponse.json({ error: "Company not found in this workspace." }, { status: 404 });
  }
  const totalPct = d.allocations.reduce((s, a) => s + a.pct, 0);
  if (Math.abs(totalPct - 100) > 0.01) {
    return NextResponse.json(
      { error: `Cost Center Class percentages must sum to 100% (currently ${totalPct.toFixed(2)}%).` },
      { status: 400 }
    );
  }
  const [row] = await db
    .insert(costCenterClasses)
    .values({
      tenant_id: d.tenantId,
      entity_id: d.entityId ?? null,
      class_name: d.className.trim(),
      category_name: d.categoryName.trim(),
      allocations_json: JSON.stringify(d.allocations),
    })
    .returning();
  return NextResponse.json({ ok: true, costCenterClass: row }, { status: 201 });
}

export async function DELETE(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const kind = url.searchParams.get("kind");
  const id = url.searchParams.get("id");
  if (!tenantId || !UUID_RE.test(tenantId) || !kind || !id) {
    return NextResponse.json({ error: "Valid tenantId UUID, kind, and id required" }, { status: 400 });
  }
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Valid UUID id required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access || (!access.permissions.canDelete && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json({ error: "RBAC: delete permission required" }, { status: 403 });
  }
  const branchEntId = access.permissions.entityId;

  await ensureErpSchemaReady();
  if (kind === "budget") {
    await db
      .delete(companyBudgets)
      .where(
        and(
          eq(companyBudgets.tenant_id, tenantId),
          eq(companyBudgets.id, id),
          ...(branchEntId ? [eq(companyBudgets.entity_id, branchEntId)] : [])
        )
      );
  } else if (kind === "category") {
    await db
      .delete(costCategories)
      .where(
        and(
          eq(costCategories.tenant_id, tenantId),
          eq(costCategories.id, id),
          ...(branchEntId ? [eq(costCategories.entity_id, branchEntId)] : [])
        )
      );
  } else if (kind === "class") {
    await db
      .delete(costCenterClasses)
      .where(
        and(
          eq(costCenterClasses.tenant_id, tenantId),
          eq(costCenterClasses.id, id),
          ...(branchEntId ? [eq(costCenterClasses.entity_id, branchEntId)] : [])
        )
      );
  } else {
    return NextResponse.json({ error: "Invalid kind" }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
