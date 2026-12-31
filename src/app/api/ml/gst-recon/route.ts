import { NextResponse, connection } from "next/server";
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import {
  db,
  entities,
  gstPortalRecords,
  mlModelRegistry,
  partyProfiles,
  vouchers,
} from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { buildGstReconReport, type GstReturnKind } from "@/lib/gst-recon";
import { verifyGstinChecksum } from "@/lib/gstin-utils";
import {
  getLatestGstr3bSummaries,
  getVerifiedStaticPortalCacheMap,
} from "@/lib/gst-portal-persist";
import {
  runGstReconMlEngine,
  trainGstReconWeights,
  type GstReconMlModelState,
} from "@/lib/gst-recon-ml";
import { computeBayesianSmoothedAccuracy } from "@/lib/ml-anti-overfit";
import { upsertMlRegistryLocked } from "@/lib/ml-registry-upsert";
import {
  getSystemErrorLogReport,
  logSystemErrorSafe,
  trainErrorLogMlModel,
} from "@/lib/system-error-log";
import { applyErrorLogAdjustmentsToGstWeights } from "@/lib/system-error-ml-core";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_RETURNS = new Set<GstReturnKind>(["GSTR1", "GSTR1A", "GSTR2A", "GSTR2B", "GSTR3B"]);
const MODEL_KEY_PREFIX = "gst_recon_matcher_v1";

function getGstReconModelKey(tenantId: string): string {
  return `${MODEL_KEY_PREFIX}:${tenantId}`;
}

function expandIsoMonthsMmYyyy(fromIso: string, toIso: string, maxMonths = 120): string[] {
  const fa = fromIso.match(/^(\d{4})-(\d{2})/);
  const ta = toIso.match(/^(\d{4})-(\d{2})/);
  if (!fa || !ta) return [];
  const start = Number(fa[1]) * 12 + (Number(fa[2]) - 1);
  const end = Math.min(Number(ta[1]) * 12 + (Number(ta[2]) - 1), start + maxMonths - 1);
  const out: string[] = [];
  for (let i = start; i <= end; i += 1) {
    out.push(`${String((i % 12) + 1).padStart(2, "0")}${Math.floor(i / 12)}`);
  }
  return out;
}

async function loadModelState(tenantId: string): Promise<{ state: GstReconMlModelState | null; version: number }> {
  try {
    const modelKey = getGstReconModelKey(tenantId);
    const [row] = await db
      .select({
        version: mlModelRegistry.version,
        parameters_json: mlModelRegistry.parameters_json,
      })
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, modelKey))
      .limit(1);
    if (!row?.parameters_json) return { state: null, version: 0 };
    const parsed = JSON.parse(row.parameters_json) as GstReconMlModelState;
    return { state: parsed && parsed.weights ? parsed : null, version: Number(row.version || 1) };
  } catch {
    return { state: null, version: 0 };
  }
}

async function loadReconInputs(params: {
  tenantId: string;
  scopedEntityId: string | null;
  from: string;
  to: string;
  allPeriods: boolean;
}) {
  const { tenantId, scopedEntityId, from, to, allPeriods } = params;
  const vConds = [eq(vouchers.tenant_id, tenantId)];
  if (scopedEntityId) vConds.push(eq(vouchers.entity_id, scopedEntityId));
  if (!allPeriods && from) vConds.push(gte(vouchers.posting_date, from));
  if (!allPeriods && to) vConds.push(lte(vouchers.posting_date, to));

  const pConds = [eq(gstPortalRecords.tenant_id, tenantId)];
  if (scopedEntityId) pConds.push(eq(gstPortalRecords.entity_id, scopedEntityId));
  if (!allPeriods && from && to) {
    const months = expandIsoMonthsMmYyyy(from, to, 120);
    if (months.length > 0) pConds.push(inArray(gstPortalRecords.ret_period, months));
  }

  const eConds = [eq(entities.tenant_id, tenantId)];
  if (scopedEntityId) eConds.push(eq(entities.id, scopedEntityId));

  const [vRows, portalRows, parties, entityRows, dnDirRes, glTaxRes] = await Promise.all([
    db.select().from(vouchers).where(and(...vConds)).orderBy(desc(vouchers.posting_date)),
    db.select().from(gstPortalRecords).where(and(...pConds)),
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
    db.select().from(entities).where(and(...eConds)),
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
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
        GROUP BY v.id
      `)
      .catch(() => ({ rows: [] })),
    db
      .execute(sql`
        SELECT v.id,
          COALESCE(SUM(CASE WHEN coa.name ~* '\\migst\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|igst\\s*\\d)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS igst,
          COALESCE(SUM(CASE WHEN coa.name ~* '\\mcgst\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|cgst\\s*\\d)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS cgst,
          COALESCE(SUM(CASE WHEN coa.name ~* '\\m(sgst|utgst)\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|sgst\\s*\\d|utgst\\s*\\d)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS sgst,
          COALESCE(SUM(CASE WHEN coa.name ~* '\\mcess\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|cess)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS cess,
          COALESCE(SUM(CASE WHEN (coa.account_group IN ('EXPENSE','REVENUE') OR coa.sub_group ~* '(fixed asset|purchase|sales)') AND coa.name !~* 'round\\s*off' AND coa.name !~* '\\m(igst|cgst|sgst|utgst|cess)\\M' THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS base_amt
        FROM vouchers v
        INNER JOIN journal_lines jl ON jl.voucher_id = v.id
        INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND COALESCE(v.gst_amount, 0) = 0
          AND v.is_import = false
          AND v.voucher_type IN ('SALES','PURCHASE','CREDIT_NOTE','DEBIT_NOTE','EXPENSE','JOURNAL')
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
          ${!allPeriods && from ? sql`AND v.posting_date >= ${from}` : sql``}
          ${!allPeriods && to ? sql`AND v.posting_date <= ${to}` : sql``}
        GROUP BY v.id
        HAVING COALESCE(SUM(CASE WHEN coa.name ~* '\\m(igst|cgst|sgst|utgst|cess)\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|\\m(igst|cgst|sgst|utgst)\\s*\\d)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0) > 0
      `)
      .catch(() => ({ rows: [] })),
  ]);

  const dnDirMap = new Map<string, "OUTWARD" | "INWARD" | "OTHER">();
  for (const r of (dnDirRes.rows ?? []) as Array<{ id: string; dir: string }>) {
    dnDirMap.set(String(r.id), r.dir === "OUTWARD" || r.dir === "INWARD" ? r.dir : "OTHER");
  }
  const glTaxSplits = new Map<
    string,
    { taxable: number; igst: number; cgst: number; sgst: number; cess: number; taxTotal: number }
  >();
  for (const r of (glTaxRes.rows ?? []) as Array<{
    id: string;
    igst: string;
    cgst: string;
    sgst: string;
    cess: string;
    base_amt: string;
  }>) {
    const igst = Number(Number(r.igst || 0).toFixed(2));
    const cgst = Number(Number(r.cgst || 0).toFixed(2));
    const sgst = Number(Number(r.sgst || 0).toFixed(2));
    const cess = Number(Number(r.cess || 0).toFixed(2));
    const taxTotal = Number((igst + cgst + sgst + cess).toFixed(2));
    if (taxTotal > 0) {
      glTaxSplits.set(String(r.id), {
        taxable: Number(Number(r.base_amt || 0).toFixed(2)),
        igst,
        cgst,
        sgst,
        cess,
        taxTotal,
      });
    }
  }

  return { vRows, portalRows, parties, ownGstin: entityRows[0]?.gstin ?? null, dnDirMap, glTaxSplits };
}

async function buildSchemaAndCrossReturnAudit(tenantId: string, scopedEntityId: string | null) {
  const entCond = scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``;
  const gpEntCond = scopedEntityId ? sql`AND entity_id = ${scopedEntityId}::uuid` : sql``;
  const snapEntCond = scopedEntityId ? sql`AND entity_id = ${scopedEntityId}::uuid` : sql``;

  const [glRes, schemaRes, portalMatrixRes, snapRes, cacheMap, gstr3bList] = await Promise.all([
    db
      .execute(sql`
        SELECT
          COUNT(*)::int AS posted_count,
          COUNT(*) FILTER (WHERE ABS(d.dr - d.cr) > 0.05)::int AS imbalanced_count,
          ARRAY_REMOVE(ARRAY_AGG(CASE WHEN ABS(d.dr - d.cr) > 0.05 THEN v.voucher_number ELSE NULL END), NULL) AS bad_vouchers
        FROM vouchers v
        JOIN (
          SELECT voucher_id, COALESCE(SUM(debit), 0) AS dr, COALESCE(SUM(credit), 0) AS cr
          FROM journal_lines
          GROUP BY voucher_id
        ) d ON d.voucher_id = v.id
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          ${entCond}
      `)
      .catch(() => ({ rows: [] })),
    db
      .execute(sql`
        SELECT
          COUNT(*) FILTER (WHERE v.is_import = true AND (COALESCE(TRIM(v.bill_of_entry_no), '') = '' OR COALESCE(TRIM(v.port_code), '') = ''))::int AS missing_boe_port_cnt,
          COUNT(*) FILTER (WHERE v.is_import = false AND COALESCE(v.gst_amount, 0) > 0 AND COALESCE(TRIM(v.party_gstin), '') = '')::int AS missing_gstin_taxable_cnt,
          COUNT(*) FILTER (WHERE COALESCE(TRIM(v.party_gstin), '') <> '' AND LENGTH(TRIM(v.party_gstin)) <> 15)::int AS bad_len_gstin_cnt,
          ARRAY_REMOVE(ARRAY_AGG(DISTINCT CASE WHEN COALESCE(TRIM(v.party_gstin), '') <> '' THEN UPPER(TRIM(v.party_gstin)) ELSE NULL END), NULL) AS all_gstins
        FROM vouchers v
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          ${entCond}
      `)
      .catch(() => ({ rows: [] })),
    db
      .execute(sql`
        SELECT
          return_type,
          COUNT(*)::int AS total_rows,
          COUNT(DISTINCT ret_period)::int AS periods,
          COUNT(*) FILTER (WHERE recon_status = 'RECONCILED')::int AS reconciled_cnt,
          COUNT(*) FILTER (WHERE recon_status = 'PERIOD_MISMATCH')::int AS period_diff_cnt,
          COUNT(*) FILTER (WHERE recon_status = 'MISMATCHED')::int AS mismatched_cnt,
          COUNT(*) FILTER (WHERE recon_status = 'PORTAL_ONLY')::int AS portal_only_cnt,
          COALESCE(SUM(txval::numeric), 0)::float8 AS total_txval,
          COALESCE(SUM(iamt::numeric + camt::numeric + samt::numeric + csamt::numeric), 0)::float8 AS total_tax
        FROM gst_portal_records
        WHERE tenant_id = ${tenantId}::uuid
          ${gpEntCond}
        GROUP BY return_type
        ORDER BY return_type
      `)
      .catch(() => ({ rows: [] })),
    db
      .execute(sql`
        SELECT return_type, COUNT(DISTINCT ret_period)::int AS snap_periods, COUNT(*)::int AS snap_cnt
        FROM gst_portal_api_snapshots
        WHERE tenant_id = ${tenantId}::uuid
          ${snapEntCond}
          AND ok = true
          AND is_test_mode = false
        GROUP BY return_type
      `)
      .catch(() => ({ rows: [] })),
    getVerifiedStaticPortalCacheMap(tenantId, scopedEntityId),
    getLatestGstr3bSummaries(tenantId, scopedEntityId),
  ]);

  const rowsOf = (r: unknown): Array<Record<string, unknown>> =>
    Array.isArray(r) ? (r as Array<Record<string, unknown>>) : (r as { rows?: Array<Record<string, unknown>> })?.rows ?? [];

  const glRow = rowsOf(glRes)[0] || {};
  const scRow = rowsOf(schemaRes)[0] || {};
  const allGstins = Array.isArray(scRow.all_gstins) ? (scRow.all_gstins as string[]) : [];
  const invalidChecksumGstins = allGstins.filter((g) => g && !verifyGstinChecksum(g));

  const snapMap = new Map<string, { snapPeriods: number; snapCnt: number }>();
  for (const sr of rowsOf(snapRes)) {
    snapMap.set(String(sr.return_type || "").toUpperCase(), {
      snapPeriods: Number(sr.snap_periods || 0),
      snapCnt: Number(sr.snap_cnt || 0),
    });
  }

  const portalMap = new Map<string, Record<string, unknown>>();
  for (const pr of rowsOf(portalMatrixRes)) {
    portalMap.set(String(pr.return_type || "").toUpperCase(), pr);
  }

  const crossReturnMatrix = (["GSTR1", "GSTR2A", "GSTR2B", "GSTR3B"] as const).map((rt) => {
    const pm = portalMap.get(rt);
    const sm = snapMap.get(rt);
    const totalRows = Number(pm?.total_rows || 0);
    const reconciledCnt = Number(pm?.reconciled_cnt || 0);
    const staticLockedCount =
      rt === "GSTR1"
        ? cacheMap.GSTR1.length
        : rt === "GSTR2B"
          ? cacheMap.GSTR2B.length
          : rt === "GSTR3B"
            ? cacheMap.GSTR3B.length
            : 0;
    return {
      returnType: rt,
      isStaticLocked: rt !== "GSTR2A",
      staticLockedPeriods: staticLockedCount,
      portalRows: totalRows,
      periodsCovered: Math.max(Number(pm?.periods || 0), sm?.snapPeriods || 0),
      snapshotCount: sm?.snapCnt || 0,
      reconciledCnt,
      periodDiffCnt: Number(pm?.period_diff_cnt || 0),
      mismatchedCnt: Number(pm?.mismatched_cnt || 0),
      portalOnlyCnt: Number(pm?.portal_only_cnt || 0),
      matchRatePct: totalRows > 0 ? Number(((reconciledCnt / totalRows) * 100).toFixed(1)) : rt === "GSTR3B" && staticLockedCount > 0 ? 100 : 0,
      portalTaxTotal: Number(Number(pm?.total_tax || 0).toFixed(2)),
    };
  });

  const gstr1TaxMap = new Map<string, number>();
  const gstr2bTaxMap = new Map<string, number>();
  const periodTaxRes = await db
    .execute(sql`
      SELECT return_type, ret_period,
        COALESCE(SUM(iamt::numeric + camt::numeric + samt::numeric + csamt::numeric), 0)::float8 AS tax_sum
      FROM gst_portal_records
      WHERE tenant_id = ${tenantId}::uuid
        ${gpEntCond}
        AND return_type IN ('GSTR1', 'GSTR2B')
      GROUP BY 1, 2
    `)
    .catch(() => ({ rows: [] }));
  for (const r of rowsOf(periodTaxRes)) {
    const rt = String(r.return_type || "").toUpperCase();
    const rp = String(r.ret_period || "").trim();
    const val = Number(Number(r.tax_sum || 0).toFixed(2));
    if (rt === "GSTR1") gstr1TaxMap.set(rp, val);
    if (rt === "GSTR2B") gstr2bTaxMap.set(rp, val);
  }

  const gstr3bCrossChecks = gstr3bList.slice(0, 18).map((s) => {
    const g1Tax = gstr1TaxMap.get(s.retPeriod) ?? 0;
    const g2bTax = gstr2bTaxMap.get(s.retPeriod) ?? 0;
    return {
      retPeriod: s.retPeriod,
      outward3bTax: s.outwardTaxTotal,
      gstr1Tax: g1Tax,
      outwardDiff: Number((s.outwardTaxTotal - g1Tax).toFixed(2)),
      itc3bNet: s.itcNetTotal,
      gstr2bTax: g2bTax,
      itcDiff: Number((s.itcNetTotal - g2bTax).toFixed(2)),
      paidItc: s.taxPaidItcTotal,
      paidCash: s.taxPaidCashTotal,
    };
  });

  const dupRes = await db
    .execute(sql`
      SELECT
        'BOE' AS dup_kind,
        v.entity_id::text AS entity_id,
        UPPER(TRIM(v.bill_of_entry_no)) AS ref_key,
        COUNT(*)::int AS dup_count,
        ARRAY_AGG(v.voucher_number ORDER BY v.posting_date, v.created_at) AS voucher_numbers,
        ARRAY_AGG(v.party_name ORDER BY v.posting_date, v.created_at) AS party_names,
        ARRAY_AGG(v.posting_date ORDER BY v.posting_date, v.created_at) AS posting_dates,
        ARRAY_AGG(COALESCE(v.gst_recon_status, 'PENDING') ORDER BY v.posting_date, v.created_at) AS recon_statuses,
        ARRAY_AGG(COALESCE(v.gst_amount, 0)::float8 ORDER BY v.posting_date, v.created_at) AS tax_amounts
      FROM vouchers v
      WHERE v.tenant_id = ${tenantId}::uuid
        ${entCond}
        AND v.status = 'POSTED'
        AND COALESCE(TRIM(v.bill_of_entry_no), '') <> ''
      GROUP BY v.entity_id, UPPER(TRIM(v.bill_of_entry_no))
      HAVING COUNT(*) > 1
      UNION ALL
      SELECT
        'GSTIN_INV' AS dup_kind,
        v.entity_id::text AS entity_id,
        UPPER(TRIM(v.party_gstin)) || ' • ' || UPPER(TRIM(v.supplier_invoice_no)) AS ref_key,
        COUNT(*)::int AS dup_count,
        ARRAY_AGG(v.voucher_number ORDER BY v.posting_date, v.created_at) AS voucher_numbers,
        ARRAY_AGG(v.party_name ORDER BY v.posting_date, v.created_at) AS party_names,
        ARRAY_AGG(v.posting_date ORDER BY v.posting_date, v.created_at) AS posting_dates,
        ARRAY_AGG(COALESCE(v.gst_recon_status, 'PENDING') ORDER BY v.posting_date, v.created_at) AS recon_statuses,
        ARRAY_AGG(COALESCE(v.gst_amount, 0)::float8 ORDER BY v.posting_date, v.created_at) AS tax_amounts
      FROM vouchers v
      WHERE v.tenant_id = ${tenantId}::uuid
        ${entCond}
        AND v.status = 'POSTED'
        AND COALESCE(v.is_import, false) = false
        AND LENGTH(TRIM(COALESCE(v.party_gstin, ''))) = 15
        AND COALESCE(TRIM(v.supplier_invoice_no), '') <> ''
      GROUP BY v.entity_id, UPPER(TRIM(v.party_gstin)), UPPER(TRIM(v.supplier_invoice_no))
      HAVING COUNT(*) > 1
      LIMIT 40
    `)
    .catch(() => ({ rows: [] }));

  const duplicateVouchers = rowsOf(dupRes).map((d) => ({
    dupKind: String(d.dup_kind || "BOE"),
    refKey: String(d.ref_key || ""),
    dupCount: Number(d.dup_count || 2),
    voucherNumbers: Array.isArray(d.voucher_numbers) ? (d.voucher_numbers as string[]) : [],
    partyNames: Array.isArray(d.party_names) ? (d.party_names as string[]) : [],
    postingDates: Array.isArray(d.posting_dates) ? (d.posting_dates as string[]) : [],
    reconStatuses: Array.isArray(d.recon_statuses) ? (d.recon_statuses as string[]) : [],
    taxAmounts: Array.isArray(d.tax_amounts) ? (d.tax_amounts as number[]) : [],
  }));

  return {
    checkedAt: new Date().toISOString(),
    glIntegrity: {
      postedCount: Number(glRow.posted_count || 0),
      imbalancedCount: Number(glRow.imbalanced_count || 0),
      sampleImbalancedVouchers: Array.isArray(glRow.bad_vouchers)
        ? (glRow.bad_vouchers as string[]).slice(0, 8)
        : [],
    },
    schemaViolations: {
      missingBoePortCount: Number(scRow.missing_boe_port_cnt || 0),
      missingGstinTaxableCount: Number(scRow.missing_gstin_taxable_cnt || 0),
      invalidGstinCount: invalidChecksumGstins.length,
      sampleInvalidGstins: invalidChecksumGstins.slice(0, 10),
    },
    duplicateVouchers,
    crossReturnMatrix,
    gstr3bCrossChecks,
  };
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const entityId = url.searchParams.get("entityId") || "";
  const rawReturn = (url.searchParams.get("returnType") || "GSTR2B").toUpperCase() as GstReturnKind;
  const returnType: GstReturnKind = ALLOWED_RETURNS.has(rawReturn) ? rawReturn : "GSTR2B";
  const allPeriods = url.searchParams.get("allPeriods") === "1" || url.searchParams.get("allPeriods") === "true";
  const rawFrom = url.searchParams.get("from") || "";
  const rawTo = url.searchParams.get("to") || "";
  const from = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : "";
  const to = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : "";

  if (!UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && entityId && entityId !== "ALL" && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "RBAC: restricted to another branch" }, { status: 403 });
  }
  const scopedEntityId = access.permissions.entityId || (entityId && entityId !== "ALL" ? entityId : null);

  try {
    await ensureErpSchemaReady();
    const [inputs, persisted, errorLogReport, schemaAndCrossReturnAudit] = await Promise.all([
      loadReconInputs({ tenantId, scopedEntityId, from, to, allPeriods }),
      loadModelState(tenantId),
      getSystemErrorLogReport(tenantId),
      buildSchemaAndCrossReturnAudit(tenantId, scopedEntityId),
    ]);

    const adaptedModelState = persisted.state
      ? {
          ...persisted.state,
          weights: applyErrorLogAdjustmentsToGstWeights(
            persisted.state.weights,
            errorLogReport.learnedModel.adaptiveRules
          ),
        }
      : null;

    const report = buildGstReconReport({
      returnType,
      periodLabel: allPeriods ? "All Periods" : from && to ? `${from} to ${to}` : "All Periods",
      ownGstin: inputs.ownGstin,
      vouchers: inputs.vRows,
      portalRecords: inputs.portalRows,
      partyProfiles: inputs.parties,
      debitNoteDirections: inputs.dnDirMap,
      glTaxSplits: inputs.glTaxSplits,
    });

    const audit = runGstReconMlEngine({
      report,
      modelState: adaptedModelState,
      modelVersion: persisted.version || 1,
    });

    return NextResponse.json({
      ok: true,
      audit,
      modelPersisted: Boolean(persisted.state),
      errorLogSummary: errorLogReport.summary,
      errorLogAdaptiveRules: errorLogReport.learnedModel.adaptiveRules,
      errorLogInsights: errorLogReport.learnedModel.learnedInsights,
      schemaAndCrossReturnAudit,
    });
  } catch (err) {
    await logSystemErrorSafe({
      tenantId,
      source: "api/ml/gst-recon:GET",
      message: err,
      httpStatus: 500,
      context: { returnType, entityId: scopedEntityId || "ALL" },
    });
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to run GST Recon ML audit" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const tenantId = typeof body?.tenantId === "string" ? body.tenantId : "";
  const entityId = typeof body?.entityId === "string" ? body.entityId : "";
  const rawReturn = String(body?.returnType || "GSTR2B").toUpperCase() as GstReturnKind;
  const returnType: GstReturnKind = ALLOWED_RETURNS.has(rawReturn) ? rawReturn : "GSTR2B";
  const allPeriods = body?.allPeriods === true || body?.allPeriods === "1";
  const rawFrom = typeof body?.from === "string" ? body.from : "";
  const rawTo = typeof body?.to === "string" ? body.to : "";
  const from = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : "";
  const to = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : "";

  if (!UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access || (!access.permissions.canPost && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json({ error: "RBAC: posting/admin permission required to train GST Recon ML model" }, { status: 403 });
  }
  if (access.permissions.entityId && entityId && entityId !== "ALL" && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "RBAC: restricted to another branch" }, { status: 403 });
  }
  const scopedEntityId = access.permissions.entityId || (entityId && entityId !== "ALL" ? entityId : null);

  try {
    await ensureErpSchemaReady();

    // Train on FULL tenant GST history across GSTR1 + GSTR2A + GSTR2B so vendor priors & weights stay rich
    const [trainInputs, viewInputs, prior] = await Promise.all([
      loadReconInputs({ tenantId, scopedEntityId: null, from: "", to: "", allPeriods: true }),
      scopedEntityId || !allPeriods
        ? loadReconInputs({ tenantId, scopedEntityId, from, to, allPeriods })
        : Promise.resolve(null),
      loadModelState(tenantId),
    ]);

    const trainReturns: GstReturnKind[] = ["GSTR1", "GSTR2A", "GSTR2B"];
    const trainReports = trainReturns.map((rt) =>
      buildGstReconReport({
        returnType: rt,
        periodLabel: "Full Training Corpus",
        ownGstin: trainInputs.ownGstin,
        vouchers: trainInputs.vRows,
        portalRecords: trainInputs.portalRows,
        partyProfiles: trainInputs.parties,
        debitNoteDirections: trainInputs.dnDirMap,
        glTaxSplits: trainInputs.glTaxSplits,
      })
    );

    const trainedBase = trainGstReconWeights(trainReports, prior.state);

    // Feed observed recurring GST Recon exception categories into the Error Log (closed-loop self-learning!)
    if (trainedBase.invPrefixNoiseRatePct > 0) {
      await logSystemErrorSafe({
        tenantId,
        source: "gst-recon-ml:training",
        errorCode: "INVOICE_NO_MISMATCH",
        message: `GST Recon invoice_no prefix/slash mismatch rate ${trainedBase.invPrefixNoiseRatePct}% across ${trainedBase.samplesTrained} samples`,
        context: { returnType: "ALL", invPrefixNoiseRatePct: trainedBase.invPrefixNoiseRatePct },
      });
    }
    if (trainedBase.headSwapRatePct > 0) {
      await logSystemErrorSafe({
        tenantId,
        source: "gst-recon-ml:training",
        errorCode: "TAX_HEAD_SWAP",
        message: `GST Recon IGST/CGST+SGST head swap rate ${trainedBase.headSwapRatePct}% across ${trainedBase.samplesTrained} samples`,
        context: { returnType: "ALL", headSwapRatePct: trainedBase.headSwapRatePct },
      });
    }
    if (trainedBase.periodLagRatePct > 0) {
      await logSystemErrorSafe({
        tenantId,
        source: "gst-recon-ml:training",
        errorCode: "PERIOD_MISMATCH",
        message: `GST Recon period cutoff lag rate ${trainedBase.periodLagRatePct}% across ${trainedBase.samplesTrained} samples`,
        context: { returnType: "ALL", periodLagRatePct: trainedBase.periodLagRatePct },
      });
    }

    // Train the Error-Log ML learner and fold its adaptive rules back into the GST Recon ML weights!
    const errorTrained = await trainErrorLogMlModel(tenantId);
    const modelKey = getGstReconModelKey(tenantId);
    const trainedState: GstReconMlModelState = {
      ...trainedBase,
      modelKey,
      weights: applyErrorLogAdjustmentsToGstWeights(
        trainedBase.weights,
        errorTrained.learnedModel.adaptiveRules
      ),
    };
    const accuracyScore = computeBayesianSmoothedAccuracy(
      trainedState.totalMatched,
      trainedState.samplesTrained,
      0.72,
      12,
      0.985
    ).toFixed(4);

    await upsertMlRegistryLocked({
      modelKey,
      parametersJson: JSON.stringify(trainedState),
      accuracyScore,
      samplesTrained: trainedState.samplesTrained,
      tuningWindow: "GST_RECON_ALL_PERIODS",
    });

    const nextVersion = (prior.version || 0) + 1;
    const activeInputs = viewInputs ?? trainInputs;
    const activeReport = buildGstReconReport({
      returnType,
      periodLabel: allPeriods ? "All Periods" : from && to ? `${from} to ${to}` : "All Periods",
      ownGstin: activeInputs.ownGstin,
      vouchers: activeInputs.vRows,
      portalRecords: activeInputs.portalRows,
      partyProfiles: activeInputs.parties,
      debitNoteDirections: activeInputs.dnDirMap,
      glTaxSplits: activeInputs.glTaxSplits,
    });

    const audit = runGstReconMlEngine({
      report: activeReport,
      modelState: trainedState,
      modelVersion: nextVersion,
    });
    const [errorFull, schemaAndCrossReturnAudit] = await Promise.all([
      getSystemErrorLogReport(tenantId),
      buildSchemaAndCrossReturnAudit(tenantId, scopedEntityId),
    ]);

    return NextResponse.json({
      ok: true,
      trained: true,
      modelVersion: nextVersion,
      trainingSummary: {
        samplesTrained: trainedState.samplesTrained,
        reconciledRatePct: trainedState.reconciledRatePct,
        headSwapRatePct: trainedState.headSwapRatePct,
        invPrefixNoiseRatePct: trainedState.invPrefixNoiseRatePct,
        periodLagRatePct: trainedState.periodLagRatePct,
        avgTaxRoundingDiff: trainedState.avgTaxRoundingDiff,
        vendorProfilesLearned: Object.keys(trainedState.vendorPriors).length,
        weights: trainedState.weights,
      },
      errorLogSummary: errorFull.summary,
      errorLogAdaptiveRules: errorFull.learnedModel.adaptiveRules,
      errorLogInsights: errorFull.learnedModel.learnedInsights,
      schemaAndCrossReturnAudit,
      audit,
    });
  } catch (err) {
    await logSystemErrorSafe({
      tenantId,
      source: "api/ml/gst-recon:POST",
      message: err,
      httpStatus: 500,
      context: { returnType, entityId: scopedEntityId || "ALL" },
    });
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to train GST Recon ML model" },
      { status: 500 }
    );
  }
}
