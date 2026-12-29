import { NextResponse, connection } from "next/server";
import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import { db, entities, journalLines, voucherInventoryLines, vouchers } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import type { NicEwayBillEntry, NicEwayBillPayload } from "@/lib/eway-boe-json";
import { buildEwayBillEntryFromVoucher, isImportBoeVoucher } from "@/lib/eway-period-json";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const entityId = url.searchParams.get("entityId") || "";
  const voucherId = url.searchParams.get("voucherId") || "";
  const from = url.searchParams.get("from") || "";
  const to = url.searchParams.get("to") || "";
  const scope = (url.searchParams.get("scope") || "ALL").toUpperCase(); // ALL | IMPORT | PURCHASE | SALES
  const preview = url.searchParams.get("preview") === "1";

  if (!UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }
  if (voucherId && !UUID_RE.test(voucherId)) {
    return NextResponse.json({ error: "Valid voucherId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && entityId && entityId !== "ALL" && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }
  const scopedEntityId = access.permissions.entityId || (entityId && entityId !== "ALL" ? entityId : null);

  await ensureErpSchemaReady();

  const vConds = [eq(vouchers.tenant_id, tenantId)];
  if (scopedEntityId) vConds.push(eq(vouchers.entity_id, scopedEntityId));

  if (voucherId) {
    vConds.push(eq(vouchers.id, voucherId));
  } else {
    vConds.push(eq(vouchers.status, "POSTED"));
    if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) vConds.push(gte(vouchers.posting_date, from));
    if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) vConds.push(lte(vouchers.posting_date, to));
    if (scope === "SALES") {
      vConds.push(inArray(vouchers.voucher_type, ["SALES", "CREDIT_NOTE"]));
    } else if (scope === "PURCHASE" || scope === "IMPORT") {
      vConds.push(inArray(vouchers.voucher_type, ["PURCHASE", "DEBIT_NOTE"]));
    } else {
      vConds.push(inArray(vouchers.voucher_type, ["SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE"]));
    }
  }

  const rawVouchers = await db
    .select()
    .from(vouchers)
    .where(and(...vConds))
    .orderBy(asc(vouchers.posting_date), asc(vouchers.voucher_number))
    .limit(500);

  const selectedVouchers =
    !voucherId && scope === "IMPORT"
      ? rawVouchers.filter((v) => isImportBoeVoucher(v))
      : rawVouchers;

  if (selectedVouchers.length === 0) {
    if (preview) {
      return NextResponse.json({
        ok: true,
        count: 0,
        warnings: ["No qualifying vouchers found in selected period/scope."],
        payload: { version: "1.0.0621", billLists: [] } satisfies NicEwayBillPayload,
      });
    }
    return NextResponse.json({ error: "No qualifying vouchers found for E-Way Bill JSON in this period/scope." }, { status: 404 });
  }

  const vIds = selectedVouchers.map((v) => v.id);
  const entIds = Array.from(new Set(selectedVouchers.map((v) => v.entity_id)));

  const [invRows, jrnRows, entRows] = await Promise.all([
    db
      .select()
      .from(voucherInventoryLines)
      .where(and(eq(voucherInventoryLines.tenant_id, tenantId), inArray(voucherInventoryLines.voucher_id, vIds)))
      .orderBy(asc(voucherInventoryLines.line_no)),
    db
      .select()
      .from(journalLines)
      .where(and(eq(journalLines.tenant_id, tenantId), inArray(journalLines.voucher_id, vIds)))
      .orderBy(asc(journalLines.line_no)),
    db
      .select()
      .from(entities)
      .where(and(eq(entities.tenant_id, tenantId), inArray(entities.id, entIds))),
  ]);

  const entMap = new Map(entRows.map((e) => [e.id, e]));
  const invByVch = new Map<string, typeof invRows>();
  for (const r of invRows) {
    const arr = invByVch.get(r.voucher_id) ?? [];
    arr.push(r);
    invByVch.set(r.voucher_id, arr);
  }
  const jrnByVch = new Map<string, typeof jrnRows>();
  for (const r of jrnRows) {
    const arr = jrnByVch.get(r.voucher_id) ?? [];
    arr.push(r);
    jrnByVch.set(r.voucher_id, arr);
  }

  const billLists: NicEwayBillEntry[] = [];
  const warnings: string[] = [];

  for (const v of selectedVouchers) {
    const { entry, warnings: w } = buildEwayBillEntryFromVoucher({
      voucher: v,
      entity: entMap.get(v.entity_id) ?? null,
      inventoryLines: invByVch.get(v.id) ?? [],
      journalLines: jrnByVch.get(v.id) ?? [],
    });
    billLists.push(entry);
    warnings.push(...w);
  }

  const payload: NicEwayBillPayload = {
    version: "1.0.0621",
    billLists,
  };

  if (preview) {
    return NextResponse.json({
      ok: true,
      count: billLists.length,
      warnings: warnings.slice(0, 100),
      payload,
    });
  }

  const slug = voucherId
    ? `EWAY_${(billLists[0]?.docNo || selectedVouchers[0].voucher_number).replace(/[^A-Za-z0-9_-]/g, "_")}.json`
    : `EWAY_PERIOD_${from || "ALL"}_to_${to || "ALL"}_${scope}.json`;

  return new NextResponse(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slug}"`,
      "X-Eway-Bill-Count": String(billLists.length),
      "X-Eway-Warning-Count": String(warnings.length),
      "Cache-Control": "no-store",
    },
  });
}
