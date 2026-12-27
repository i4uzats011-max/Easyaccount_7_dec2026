import { NextResponse, connection } from "next/server";
import { and, desc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import {
  accountGroups,
  bankAllocations,
  billAllocations,
  chartOfAccounts,
  db,
  entities,
  godowns,
  inventoryItems,
  journalLines,
  partyProfiles,
  unitMasters,
  voucherInventoryLines,
  vouchers,
} from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { buildTallyExportEnvelope } from "@/lib/tally-xml-exporter";

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const entityId = url.searchParams.get("entityId");
  const voucherType = (url.searchParams.get("voucherType") || "").trim().toUpperCase();
  const from = (url.searchParams.get("from") || "").trim();
  const to = (url.searchParams.get("to") || "").trim();
  const includeMasters = url.searchParams.get("includeMasters") !== "false";

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && entityId && entityId !== "ALL" && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }
  const scopedEntityId = access.permissions.entityId || (entityId && entityId !== "ALL" ? entityId : null);

  await ensureErpSchemaReady();

  const conditions = [eq(vouchers.tenant_id, tenantId)];
  if (scopedEntityId) conditions.push(eq(vouchers.entity_id, scopedEntityId));
  if (voucherType && voucherType !== "ALL") conditions.push(eq(vouchers.voucher_type, voucherType));
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) conditions.push(gte(vouchers.posting_date, from));
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) conditions.push(lte(vouchers.posting_date, to));

  const [entityList, vRows, groupsList, unitsList, gdList, accList, partyList, itemList] =
    await Promise.all([
      db.select().from(entities).where(eq(entities.tenant_id, tenantId)),
      db
        .select()
        .from(vouchers)
        .where(and(...conditions))
        .orderBy(desc(vouchers.posting_date), desc(vouchers.created_at))
        .limit(5000),
      includeMasters
        ? db.select().from(accountGroups).where(eq(accountGroups.tenant_id, tenantId))
        : Promise.resolve([]),
      includeMasters
        ? db.select().from(unitMasters).where(eq(unitMasters.tenant_id, tenantId))
        : Promise.resolve([]),
      includeMasters
        ? db
            .select()
            .from(godowns)
            .where(
              scopedEntityId
                ? and(eq(godowns.tenant_id, tenantId), eq(godowns.entity_id, scopedEntityId))
                : eq(godowns.tenant_id, tenantId)
            )
        : Promise.resolve([]),
      db
        .select()
        .from(chartOfAccounts)
        .where(
          scopedEntityId
            ? and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, scopedEntityId))
            : eq(chartOfAccounts.tenant_id, tenantId)
        ),
      db
        .select()
        .from(partyProfiles)
        .where(
          scopedEntityId
            ? and(
                eq(partyProfiles.tenant_id, tenantId),
                or(eq(partyProfiles.entity_id, scopedEntityId), isNull(partyProfiles.entity_id))
              )
            : eq(partyProfiles.tenant_id, tenantId)
        ),
      db
        .select()
        .from(inventoryItems)
        .where(
          scopedEntityId
            ? and(eq(inventoryItems.tenant_id, tenantId), eq(inventoryItems.entity_id, scopedEntityId))
            : eq(inventoryItems.tenant_id, tenantId)
        ),
    ]);

  const vIds = vRows.map((v) => v.id);
  const [jLines, iLines, bills, banks] =
    vIds.length > 0
      ? await Promise.all([
          db.select().from(journalLines).where(inArray(journalLines.voucher_id, vIds)),
          db.select().from(voucherInventoryLines).where(inArray(voucherInventoryLines.voucher_id, vIds)),
          db.select().from(billAllocations).where(inArray(billAllocations.voucher_id, vIds)),
          db.select().from(bankAllocations).where(inArray(bankAllocations.voucher_id, vIds)),
        ])
      : [[], [], [], []];

  const targetEntity =
    entityList.find((e) => e.id === scopedEntityId) ?? entityList[0];
  const companyName = targetEntity?.name || access.tenant.name || "EasyAccount Company";

  const xml = buildTallyExportEnvelope({
    companyName,
    accountGroups: groupsList,
    units: unitsList,
    godowns: gdList,
    accounts: accList,
    parties: partyList,
    items: itemList,
    vouchers: vRows,
    journalLines: jLines,
    inventoryLines: iLines,
    billAllocations: bills,
    bankAllocations: banks,
    includeMasters,
  });

  const safeSlug = companyName.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
  const filename = `tally-export-${safeSlug}-${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}.xml`;

  return new NextResponse(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
