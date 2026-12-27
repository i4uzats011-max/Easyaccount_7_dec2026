import { NextResponse, connection } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { chartOfAccounts, db, entities, journalLines, mlModelRegistry, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import { mutateMlRegistryJsonLocked } from "@/lib/ml-registry-upsert";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function modelKey(tenantId: string) {
  return `group_of_company_map:${tenantId}`;
}

interface GroupTagMap {
  // keyed by normalized party/ledger name (lowercase trimmed) OR accountId
  byKey: Record<string, string>;
}

function parseTagMap(raw: string | null | undefined): GroupTagMap {
  if (!raw) return { byKey: {} };
  try {
    const parsed = JSON.parse(raw) as GroupTagMap;
    return { byKey: parsed.byKey ?? {} };
  } catch {
    return { byKey: {} };
  }
}

async function loadTagMap(tenantId: string): Promise<GroupTagMap> {
  const [row] = await db
    .select({ parameters_json: mlModelRegistry.parameters_json })
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, modelKey(tenantId)))
    .limit(1);
  return parseTagMap(row?.parameters_json);
}

/**
 * GET /api/accounting/group-of-company?tenantId=...
 * Aggregates Receivable ("Lena" = Dr) & Payable ("Dena" = Cr) across ALL companies/subsidiaries
 * by assigned Group of Company Name (even when PANs differ across ledgers!).
 */
export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID is required" }, { status: 400 });

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const branchEntityId = access.permissions.entityId;
  const [tagMap, entRows, accRows, jlAggRows] = await Promise.all([
    loadTagMap(tenantId),
    db
      .select()
      .from(entities)
      .where(branchEntityId ? and(eq(entities.tenant_id, tenantId), eq(entities.id, branchEntityId)) : eq(entities.tenant_id, tenantId)),
    db
      .select()
      .from(chartOfAccounts)
      .where(branchEntityId ? and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, branchEntityId)) : eq(chartOfAccounts.tenant_id, tenantId)),
    // Aggregate strictly POSTED vouchers inside PostgreSQL (avoids loading 185k+ journal_lines into RAM)
    db
      .select({
        accountId: journalLines.account_id,
        totalDr: sql<string>`COALESCE(SUM(${journalLines.debit}), 0)::numeric(18,2)`,
        totalCr: sql<string>`COALESCE(SUM(${journalLines.credit}), 0)::numeric(18,2)`,
      })
      .from(journalLines)
      .innerJoin(vouchers, eq(journalLines.voucher_id, vouchers.id))
      .where(
        branchEntityId
          ? and(eq(journalLines.tenant_id, tenantId), eq(journalLines.entity_id, branchEntityId), eq(vouchers.status, "POSTED"))
          : and(eq(journalLines.tenant_id, tenantId), eq(vouchers.status, "POSTED"))
      )
      .groupBy(journalLines.account_id),
  ]);

  const entById = new Map(entRows.map((e) => [e.id, e]));

  // Net Dr(+) / Cr(-) per accountId
  const netByAcc = new Map<string, number>();
  for (const a of accRows) {
    const op = Math.abs(Number(a.opening_balance || 0));
    netByAcc.set(a.id, String(a.opening_balance_type || "DR").toUpperCase() === "CR" ? -op : op);
  }
  for (const row of jlAggRows) {
    const prev = netByAcc.get(row.accountId) ?? 0;
    netByAcc.set(row.accountId, prev + Number(row.totalDr || 0) - Number(row.totalCr || 0));
  }

  // Group balances by Group of Company Name (or ledger name match if untagged!)
  const resolveGroupName = (acc: typeof chartOfAccounts.$inferSelect): string => {
    const byId = tagMap.byKey[acc.id];
    if (byId) return byId;
    const byName = tagMap.byKey[acc.name.trim().toLowerCase()];
    if (byName) return byName;
    return "";
  };

  const groupsAgg = new Map<
    string,
    {
      groupName: string;
      totalLenaDr: number;
      totalDenaCr: number;
      netBalance: number;
      companyCount: Set<string>;
      entries: Array<{
        entityId: string;
        companyCode: string;
        companyName: string;
        ledgerName: string;
        accountId: string;
        lenaDr: number;
        denaCr: number;
        netSigned: number;
      }>;
    }
  >();

  // Only include party-type / tagged accounts to stay focused & accurate
  const taggedAccounts = accRows.filter((a) => {
    const g = resolveGroupName(a);
    return Boolean(g);
  });

  for (const acc of taggedAccounts) {
    const gName = resolveGroupName(acc);
    const net = Number((netByAcc.get(acc.id) ?? 0).toFixed(2));
    const ent = acc.entity_id ? entById.get(acc.entity_id) : undefined;
    const lenaDr = net > 0 ? net : 0;
    const denaCr = net < 0 ? Math.abs(net) : 0;

    const bucket = groupsAgg.get(gName) ?? {
      groupName: gName,
      totalLenaDr: 0,
      totalDenaCr: 0,
      netBalance: 0,
      companyCount: new Set<string>(),
      entries: [],
    };
    bucket.totalLenaDr = Number((bucket.totalLenaDr + lenaDr).toFixed(2));
    bucket.totalDenaCr = Number((bucket.totalDenaCr + denaCr).toFixed(2));
    bucket.netBalance = Number((bucket.totalLenaDr - bucket.totalDenaCr).toFixed(2));
    if (ent) bucket.companyCount.add(ent.id);
    bucket.entries.push({
      entityId: acc.entity_id || "",
      companyCode: ent?.company_code || "",
      companyName: ent?.name || "",
      ledgerName: acc.name,
      accountId: acc.id,
      lenaDr,
      denaCr,
      netSigned: net,
    });
    groupsAgg.set(gName, bucket);
  }

  return NextResponse.json({
    ok: true,
    tags: tagMap.byKey,
    groups: Array.from(groupsAgg.values())
      .map((g) => ({
        groupName: g.groupName,
        totalLenaDr: g.totalLenaDr,
        totalDenaCr: g.totalDenaCr,
        netBalance: g.netBalance,
        companyCount: g.companyCount.size,
        entries: g.entries.sort((a, b) => a.companyCode.localeCompare(b.companyCode)),
      }))
      .sort((a, b) => Math.abs(b.netBalance) - Math.abs(a.netBalance)),
    availablePartyLedgers: accRows
      .filter((a) => /debtor|creditor|party|sundry/i.test(`${a.sub_group || ""} ${a.parent_group_name || ""}`) || Boolean(a.is_billwise_on))
      .slice(0, 300)
      .map((a) => ({
        accountId: a.id,
        name: a.name,
        companyCode: a.entity_id ? entById.get(a.entity_id)?.company_code || "" : "",
        currentGroup: resolveGroupName(a),
      })),
  });
}

const assignSchema = z.object({
  tenantId: z.string().uuid(),
  accountId: z.string().uuid().optional(),
  ledgerName: z.string().trim().min(1).max(200).optional(),
  groupOfCompany: z.string().trim().max(120),
});

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = assignSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate || access.permissions.entityId) {
    return NextResponse.json({ error: "Workspace-wide write access required to modify Group of Company tags." }, { status: 403 });
  }

  const key = d.accountId || (d.ledgerName ? d.ledgerName.toLowerCase() : "");
  if (!key) return NextResponse.json({ error: "accountId or ledgerName is required" }, { status: 400 });
  if (d.accountId) {
    const [accCheck] = await db
      .select({ id: chartOfAccounts.id })
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.id, d.accountId), eq(chartOfAccounts.tenant_id, d.tenantId)))
      .limit(1);
    if (!accCheck) {
      return NextResponse.json({ error: "Account not found in this workspace." }, { status: 404 });
    }
  }

  const totalTags = await mutateMlRegistryJsonLocked({
    modelKey: modelKey(d.tenantId),
    tuningWindow: "TENANT_GROUP_OF_COMPANY_MAP",
    defaultAccuracyScore: "1.0000",
    parse: parseTagMap,
    mutate: (map) => {
      const nextByKey = { ...map.byKey };
      if (!d.groupOfCompany.trim()) {
        delete nextByKey[key];
      } else {
        nextByKey[key] = d.groupOfCompany.trim();
      }
      const next: GroupTagMap = { byKey: nextByKey };
      return {
        next,
        accuracyScore: "1.0000",
        samplesTrained: Object.keys(nextByKey).length,
        result: Object.keys(nextByKey).length,
      };
    },
  });
  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    actorUserId: user.id,
    actorEmail: user.email,
    action: "GROUP_OF_COMPANY_TAG_UPDATED",
    resourceType: "GROUP_TAG",
    resourceId: key,
    summary: d.groupOfCompany.trim()
      ? `Mapped "${key}" -> Group "${d.groupOfCompany.trim()}"`
      : `Removed Group mapping for "${key}"`,
  });

  return NextResponse.json({ ok: true, key, groupOfCompany: d.groupOfCompany.trim(), totalTags });
}
