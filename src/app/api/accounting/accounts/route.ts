import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { chartOfAccounts, db, entities } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";

const createAccountSchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  name: z.string().min(2).max(120),
  glCode: z.string().max(24).optional().default(""),
  accountGroup: z.enum(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]).default("REVENUE"),
  subGroup: z.string().max(80).optional().default("General"),
  openingBalance: z.number().finite().optional().default(0),
  openingBalanceType: z.enum(["DR", "CR"]).optional().default("DR"),
  effectiveFrom: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/).optional().default(""),
});

const GROUP_PREFIX: Record<string, string> = {
  ASSET: "11",
  LIABILITY: "21",
  EQUITY: "31",
  REVENUE: "41",
  EXPENSE: "51",
};

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = createAccountSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== d.entityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  const [entity] = await db
    .select()
    .from(entities)
    .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)))
    .limit(1);
  if (!entity) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

  const glCode =
    d.glCode.trim() || `${GROUP_PREFIX[d.accountGroup] ?? "49"}${Date.now().toString().slice(-4)}`;
  const nowD = new Date(Date.now() + 330 * 60_000);
  const defFyStart = `${nowD.getUTCMonth() >= 3 ? nowD.getUTCFullYear() : nowD.getUTCFullYear() - 1}-04-01`;
  const effectiveFrom =
    d.effectiveFrom && /^\d{4}-\d{2}-\d{2}$/.test(d.effectiveFrom)
      ? d.effectiveFrom
      : entity.books_beginning_from || defFyStart;

  const [account] = await db
    .insert(chartOfAccounts)
    .values({
      tenant_id: d.tenantId,
      entity_id: d.entityId,
      gl_code: glCode,
      name: d.name.trim(),
      account_group: d.accountGroup,
      sub_group: d.subGroup.trim() || "General",
      opening_balance: Math.abs(d.openingBalance).toFixed(2),
      opening_balance_type:
        d.openingBalance < 0
          ? d.openingBalanceType === "CR"
            ? "DR"
            : "CR"
          : d.openingBalanceType,
      effective_from: effectiveFrom,
    })
    .returning();

  const allEntityAccs = await db
    .select({ op: chartOfAccounts.opening_balance, typ: chartOfAccounts.opening_balance_type })
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.tenant_id, d.tenantId), eq(chartOfAccounts.entity_id, d.entityId)));
  const totalOpeningDr = Number(allEntityAccs.reduce((s, a) => s + ((a.typ || "DR").toUpperCase() === "CR" ? 0 : Math.abs(Number(a.op || 0))), 0).toFixed(2));
  const totalOpeningCr = Number(allEntityAccs.reduce((s, a) => s + ((a.typ || "DR").toUpperCase() === "CR" ? Math.abs(Number(a.op || 0)) : 0), 0).toFixed(2));
  const opDiff = Number((totalOpeningDr - totalOpeningCr).toFixed(2));

  return NextResponse.json({
    ok: true,
    account,
    openingSummary: {
      totalOpeningDr,
      totalOpeningCr,
      difference: Math.abs(opDiff),
      diffSide: opDiff > 0 ? "CR" : opDiff < 0 ? "DR" : "BALANCED",
    },
  }, { status: 201 });
}

const updateAccountSchema = z.object({
  tenantId: z.string().uuid(),
  accountId: z.string().uuid(),
  name: z.string().min(2).max(120).optional(),
  glCode: z.string().max(24).optional(),
  accountGroup: z.enum(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]).optional(),
  subGroup: z.string().max(80).optional(),
  openingBalance: z.number().finite().optional(),
  openingBalanceType: z.enum(["DR", "CR"]).optional(),
  effectiveFrom: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/).optional(),
});

export async function PATCH(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = updateAccountSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 });
  }

  const [before] = await db
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.id, d.accountId), eq(chartOfAccounts.tenant_id, d.tenantId)))
    .limit(1);
  if (!before) return NextResponse.json({ error: "Ledger account not found" }, { status: 404 });
  if (access.permissions.entityId && access.permissions.entityId !== before.entity_id) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  const updates: Partial<typeof chartOfAccounts.$inferInsert> = {};
  if (d.name !== undefined) updates.name = d.name.trim();
  if (d.glCode !== undefined && d.glCode.trim()) updates.gl_code = d.glCode.trim();
  if (d.accountGroup !== undefined) updates.account_group = d.accountGroup;
  if (d.subGroup !== undefined) updates.sub_group = d.subGroup.trim();
  if (d.openingBalance !== undefined) {
    const baseType = d.openingBalanceType ?? before.opening_balance_type ?? "DR";
    updates.opening_balance = Math.abs(d.openingBalance).toFixed(2);
    updates.opening_balance_type =
      d.openingBalance < 0 ? (baseType === "CR" ? "DR" : "CR") : baseType;
  } else if (d.openingBalanceType !== undefined) {
    updates.opening_balance_type = d.openingBalanceType;
  }
  if (d.effectiveFrom && /^\d{4}-\d{2}-\d{2}$/.test(d.effectiveFrom)) {
    updates.effective_from = d.effectiveFrom;
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ ok: true, account: before });
  }

  const [account] = await db
    .update(chartOfAccounts)
    .set(updates)
    .where(and(eq(chartOfAccounts.id, d.accountId), eq(chartOfAccounts.tenant_id, d.tenantId)))
    .returning();

  if (!account) return NextResponse.json({ error: "Ledger account not found" }, { status: 404 });
  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    actorUserId: user.id,
    actorEmail: user.email,
    action: "LEDGER_MASTER_ALTERED",
    resourceType: "chart_of_accounts",
    resourceId: account.id,
    summary: `Altered GL "${account.name}" (${account.gl_code})`,
    before: {
      name: before.name,
      account_group: before.account_group,
      opening_balance: before.opening_balance,
      opening_balance_type: before.opening_balance_type,
      effective_from: before.effective_from,
    },
    after: {
      name: account.name,
      account_group: account.account_group,
      opening_balance: account.opening_balance,
      opening_balance_type: account.opening_balance_type,
      effective_from: account.effective_from,
    },
  });
  return NextResponse.json({ ok: true, account });
}
