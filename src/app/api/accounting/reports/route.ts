import { NextResponse } from "next/server";
import { connection } from "next/server";
import { and, eq, gte, lte, sql } from "drizzle-orm";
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

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }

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

  const [financials, entityList, voucherListRaw, tdsList, payrollList, dnDirRes] = await Promise.all([
    computeFinancialStatements(tenantId, effectiveEntityId, { fromDate, toDate }),
    db
      .select()
      .from(entities)
      .where(effectiveEntityId ? and(eq(entities.tenant_id, tenantId), eq(entities.id, effectiveEntityId)) : eq(entities.tenant_id, tenantId)),
    db
      .select({
        id: vouchers.id,
        entity_id: vouchers.entity_id,
        voucher_number: vouchers.voucher_number,
        voucher_type: vouchers.voucher_type,
        posting_date: vouchers.posting_date,
        party_gstin: vouchers.party_gstin,
        taxable_amount: vouchers.taxable_amount,
        gst_amount: vouchers.gst_amount,
        igst_amount: vouchers.igst_amount,
        cgst_amount: vouchers.cgst_amount,
        sgst_amount: vouchers.sgst_amount,
        cess_amount: vouchers.cess_amount,
        total_amount: vouchers.total_amount,
        eway_bill_no: vouchers.eway_bill_no,
        irn_no: vouchers.irn_no,
        is_import: vouchers.is_import,
        is_rcm: vouchers.is_rcm,
        is_eligible_for_itc: vouchers.is_eligible_for_itc,
        gst_registration_type: vouchers.gst_registration_type,
        gst_return_section: vouchers.gst_return_section,
        bill_of_entry_no: vouchers.bill_of_entry_no,
        bill_of_entry_date: vouchers.bill_of_entry_date,
        bill_of_lading_no: vouchers.bill_of_lading_no,
        bill_of_lading_date: vouchers.bill_of_lading_date,
        port_code: vouchers.port_code,
        country_of_residence: vouchers.country_of_residence,
        assessable_value: vouchers.assessable_value,
        status: vouchers.status,
      })
      .from(vouchers)
      .where(and(...vchConds)),
    db.select().from(tdsChallans).where(and(...tdsConds)),
    db.select().from(payrollRuns).where(and(...payConds)),
    db
      .execute(sql`
        SELECT v.id,
          CASE
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'REVENUE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'OUTWARD'
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'EXPENSE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'INWARD'
            ELSE 'OTHER'
          END AS dir
        FROM vouchers v
        INNER JOIN journal_lines jl ON jl.voucher_id = v.id
        INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND v.voucher_type = 'DEBIT_NOTE'
          ${effectiveEntityId ? sql`AND v.entity_id = ${effectiveEntityId}::uuid` : sql``}
        GROUP BY v.id
      `)
      .catch(() => ({ rows: [] })),
  ]);
  const voucherList = voucherListRaw as unknown as Array<typeof vouchers.$inferSelect>;

  const dnDirMap = new Map<string, "OUTWARD" | "INWARD" | "OTHER">();
  for (const r of (dnDirRes.rows ?? []) as Array<{ id: string; dir: string }>) {
    const dir = r.dir === "OUTWARD" || r.dir === "INWARD" ? r.dir : "OTHER";
    dnDirMap.set(String(r.id), dir);
  }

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
  const nowD = new Date(Date.now() + 330 * 60_000);
  const defaultRetPeriod = `${String(nowD.getUTCMonth() + 1).padStart(2, "0")}${nowD.getUTCFullYear()}`;
  const rawRetPeriod = (url.searchParams.get("retPeriod") || "").trim();
  const retPeriod = /^(0[1-9]|1[0-2])\d{4}$/.test(rawRetPeriod) ? rawRetPeriod : defaultRetPeriod;
  const { gstr1, gstr2a, gstr2b, gstr3b } = buildGstReturnsPack({
    gstEntities,
    vouchers: voucherList,
    retPeriod,
    iffMode,
    debitNoteDirections: dnDirMap,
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
