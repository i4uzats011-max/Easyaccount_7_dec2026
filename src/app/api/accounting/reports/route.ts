import { NextResponse } from "next/server";
import { connection } from "next/server";
import { eq } from "drizzle-orm";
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

  const [financials, entityList, rawVoucherList, tdsList, payrollList] = await Promise.all([
    computeFinancialStatements(tenantId, entityId || null, { fromDate, toDate }),
    db.select().from(entities).where(eq(entities.tenant_id, tenantId)),
    db.select().from(vouchers).where(eq(vouchers.tenant_id, tenantId)),
    db.select().from(tdsChallans).where(eq(tdsChallans.tenant_id, tenantId)),
    db.select().from(payrollRuns).where(eq(payrollRuns.tenant_id, tenantId)),
  ]);

  const voucherList = rawVoucherList.filter((v) => {
    if (entityId && v.entity_id !== entityId) return false;
    if (fromDate && String(v.posting_date || "") < fromDate) return false;
    if (toDate && String(v.posting_date || "") > toDate) return false;
    return true;
  });

  const gstEntities = entityList.filter((e) => e.is_gst_registered);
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
      totalDeducted: tdsList.reduce((s, t) => s + Number(t.tds_amount), 0),
      challans: tdsList,
    },
    payrollSummary: {
      totalGross: payrollList.reduce((s, p) => s + Number(p.gross_salary), 0),
      totalEpf: payrollList.reduce((s, p) => s + Number(p.epf_employee) + Number(p.epf_employer), 0),
      totalEsi: payrollList.reduce((s, p) => s + Number(p.esi_employee) + Number(p.esi_employer), 0),
      runs: payrollList,
    },
  };

  let archivedAsset: { bucket: string; key: string; viewUrl: string } | null = null;
  if (archive) {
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
