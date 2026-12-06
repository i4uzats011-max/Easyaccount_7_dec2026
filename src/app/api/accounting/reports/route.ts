import { NextResponse } from "next/server";
import { connection } from "next/server";
import { eq } from "drizzle-orm";
import { db, entities, payrollRuns, tdsChallans, vouchers } from "@/db";
import { computeFinancialStatements, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { uploadSystemAsset } from "@/lib/storage";

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const entityId = url.searchParams.get("entityId");
  const archive = url.searchParams.get("archive") === "true";

  if (!tenantId) return NextResponse.json({ error: "tenantId required" }, { status: 400 });

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const [financials, entityList, voucherList, tdsList, payrollList] = await Promise.all([
    computeFinancialStatements(tenantId, entityId || null),
    db.select().from(entities).where(eq(entities.tenant_id, tenantId)),
    db.select().from(vouchers).where(eq(vouchers.tenant_id, tenantId)),
    db.select().from(tdsChallans).where(eq(tdsChallans.tenant_id, tenantId)),
    db.select().from(payrollRuns).where(eq(payrollRuns.tenant_id, tenantId)),
  ]);

  const gstEntities = entityList.filter((e) => e.is_gst_registered);
  const gstEntityIds = new Set(gstEntities.map((e) => e.id));
  const gstSales = voucherList.filter((v) => v.voucher_type === "SALES" && gstEntityIds.has(v.entity_id));
  const gstPurchases = voucherList.filter(
    (v) => v.voucher_type === "PURCHASE" && gstEntityIds.has(v.entity_id)
  );

  const gstr1 = {
    fp: "122026",
    gstins: gstEntities.map((e) => e.gstin).filter(Boolean),
    b2bInvoices: gstSales.map((v) => ({
      inum: v.voucher_number,
      idt: v.posting_date,
      ctin: v.party_gstin,
      val: Number(v.total_amount),
      txval: Number(v.taxable_amount),
      gst: Number(v.gst_amount),
      irn: v.irn_no,
      ewb: v.eway_bill_no,
    })),
    outputTaxTotal: gstSales.reduce((s, v) => s + Number(v.gst_amount), 0),
    inputTaxCreditTotal: gstPurchases.reduce((s, v) => s + Number(v.gst_amount), 0),
  };

  const payload = {
    financials,
    gstr1,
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
