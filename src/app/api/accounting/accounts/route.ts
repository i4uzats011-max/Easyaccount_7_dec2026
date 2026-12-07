import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { chartOfAccounts, db, entities } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";

const createAccountSchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  name: z.string().min(2).max(120),
  glCode: z.string().max(24).optional().default(""),
  accountGroup: z.enum(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]).default("REVENUE"),
  subGroup: z.string().max(80).optional().default("General"),
  openingBalance: z.number().optional().default(0),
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

  const [entity] = await db
    .select()
    .from(entities)
    .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)))
    .limit(1);
  if (!entity) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

  const glCode =
    d.glCode.trim() || `${GROUP_PREFIX[d.accountGroup] ?? "49"}${Date.now().toString().slice(-4)}`;

  const [account] = await db
    .insert(chartOfAccounts)
    .values({
      tenant_id: d.tenantId,
      entity_id: d.entityId,
      gl_code: glCode,
      name: d.name.trim(),
      account_group: d.accountGroup,
      sub_group: d.subGroup.trim() || "General",
      opening_balance: d.openingBalance.toFixed(2),
    })
    .returning();

  return NextResponse.json({ ok: true, account }, { status: 201 });
}
