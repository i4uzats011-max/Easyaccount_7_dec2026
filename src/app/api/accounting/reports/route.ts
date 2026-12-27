import { NextResponse } from "next/server";
import { connection } from "next/server";
import { and, eq, gte, lte } from "drizzle-orm";
import { db, entities, payrollRuns, tdsChallans, vouchers } from "@/db";
import { computeFinancialStatements, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { buildGstReturnsPack } from "@/lib/gst";
import { uploadSystemAsset } from "@/lib/storage";

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const entityId = url.searchParams.get("entityId");
  const archive = url.searchParams.get("archive") === "true";
  const fromDate = (url.searchParams.get("fromDate") || url.searchParams.get("from") || "").trim() || null;
  const toDate = (url.searchParams.get("toDate") || url.searchParams.get("to") || "").trim() || null;

  if (!tenantId) return NextResponse.json({ error: "tenantId required" }, { status: 400 });

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const branchEntityId = access.permissions.entityId;
  if (branchEntityId && entityId && entityId !== "ALL" && entityId !== branchEntityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  const effectiveEntityId = branchEntityId || (entityId && entityId !== "ALL" ? entityId : null);

  const vchConds = [eq(vouchers.tenant_id, tenantId)];
  if (effectiveEntityId) vchConds.push(eq(vouchers.entity_id, effectiveEntityId));
  if (fromDate && /^\d{4}-\d{2}-\d{2}$/.test(fromDate)) vchConds.push(gte(vouchers.posting_date, fromDate));
  if (toDate && /^\d{4}-\d{2}-\d{2}$/.test(toDate)) vchConds.push(lte(vouchers.posting_date, toDate));

  const tdsConds = [eq(tdsChallans.tenant_id, tenantId)];
  if (effectiveEntityId) tdsConds.push(eq(tdsChallans.entity_id, effectiveEntityId));

  const payConds = [eq(payrollRuns.tenant_id, tenantId)];
  if (effectiveEntityId) payConds.push(eq(payrollRuns.entity_id, effectiveEntityId));

  const [financials, entityList, voucherList, tdsList, payrollList] = await Promise.all([
    computeFinancialStatements(tenantId, effectiveEntityId, { fromDate, toDate }),
    db
      .select()
      .from(entities)
      .where(effectiveEntityId ? and(eq(entities.tenant_id, tenantId), eq(entities.id, effectiveEntityId)) : eq(entities.tenant_id, tenantId)),
    db.select().from(vouchers).where(and(...vchConds)),
    db.select().from(tdsChallans).where(and(...tdsConds)),
    db.select().from(payrollRuns).where(and(...payConds)),
  ]);

  const filteredTdsList = tdsList.filter((t) => {
    const dStr = t.created_at instanceof Date ? t.created_at.toISOString().slice(0, 10) : String(t.created_at || "").slice(0, 10);
    if (fromDate && dStr && dStr < fromDate) return false;
    if (toDate && dStr && dStr > toDate) return false;
    return true;
  });

  const filteredPayrollList = payrollList.filter((p) => {
    if (fromDate && p.month_key && `${p.month_key}-31` < fromDate) return false;
    if (toDate && p.month_key && `${p.month_key}-01` > toDate) return false;
    return true;
  });

  const gstEntities = entityList.filter(
    (e) => e.is_gst_registered && (!effectiveEntityId || e.id === effectiveEntityId)
  );
  const iffMode = url.searchParams.get("iff") === "true";
  const nowD = new Date();
  const defaultRetPeriod = `${String(nowD.getMonth() + 1).padStart(2, "0")}${nowD.getFullYear()}`;
  const { gstr1, gstr2a, gstr2b, gstr3b } = buildGstReturnsPack({
    gstEntities,
    vouchers: voucherList,
    retPeriod: url.searchParams.get("retPeriod") || defaultRetPeriod,
    iffMode,
  });

  const payload = {
    financials,
    gstr1,
    gstr2a,
    gstr2b,
    gstr3b,
    tdsSummary: {
      totalDeducted: filteredTdsList.reduce((s, t) => s + Number(t.tds_amount), 0),
      challans: filteredTdsList,
    },
    payrollSummary: {
      totalGross: filteredPayrollList.reduce((s, p) => s + Number(p.gross_salary), 0),
      totalEpf: filteredPayrollList.reduce((s, p) => s + Number(p.epf_employee) + Number(p.epf_employer), 0),
      totalEsi: filteredPayrollList.reduce((s, p) => s + Number(p.esi_employee) + Number(p.esi_employer), 0),
      runs: filteredPayrollList,
    },
  };

  let archivedAsset: { bucket: string; key: string; viewUrl: string } | null = null;
  if (archive) {
    if (!access.permissions.canCreate && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "Write permission required to archive audit packs." }, { status: 403 });
    }
    const key = `reports/${tenantId}/audit-pack-${Date.now()}.json`;
    archivedAsset = await uploadSystemAsset(
      key,
      JSON.stringify(payload, null, 2),
      "application/json",
      "assets"
    );
  }

  return NextResponse.json({ ...payload, archivedAsset });
}
