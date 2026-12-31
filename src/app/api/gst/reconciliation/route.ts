import { NextResponse, connection } from "next/server";
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import {
  chartOfAccounts,
  db,
  entities,
  gstPortalRecords,
  journalLines,
  partyProfiles,
  vouchers,
} from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";
import {
  buildGstReconReport,
  buildGstr9And9cArchitecture,
  normalizeInvKey,
  toMmYyyy,
  type GstReturnKind,
} from "@/lib/gst-recon";
import { parseGstDateToIso } from "@/lib/gst-reg-date";
import {
  resolveEntityGstRegistrationDate,
  saveEntityGstRegistrationDate,
} from "@/lib/gst-reg-date-server";
import { isExplicitInputCreditGstLedger, isOutputGstLedger } from "@/lib/tax-ledger-selector";
import {
  getGstr1ExtraTablesFromSnapshots,
  getLatestGstr3bSummaries,
  getVerifiedStaticPortalCacheMap,
  persistPortalReturnRowsToDb,
  saveGstPortalApiSnapshot,
} from "@/lib/gst-portal-persist";
import {
  detectDocSequenceGaps,
  type BooksMonthly3bSummary,
  type NilSummaryInput,
} from "@/lib/gst-summary-recon";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function expandIsoMonthsMmYyyy(fromIso: string, toIso: string, maxMonths = 120): string[] {
  const fm = fromIso.match(/^(\d{4})-(\d{2})-\d{2}$/);
  const tm = toIso.match(/^(\d{4})-(\d{2})-\d{2}$/);
  if (!fm || !tm) return [];
  const a = Number(fm[1]) * 12 + (Number(fm[2]) - 1);
  const b = Number(tm[1]) * 12 + (Number(tm[2]) - 1);
  const start = Math.min(a, b);
  const end = Math.min(Math.max(a, b), start + maxMonths - 1);
  const out: string[] = [];
  for (let i = start; i <= end; i += 1) {
    out.push(`${String((i % 12) + 1).padStart(2, "0")}${Math.floor(i / 12)}`);
  }
  return out;
}

function mmYyyyToBounds(p: string): { from: string; to: string } | null {
  if (!/^(0[1-9]|1[0-2])\d{4}$/.test(p)) return null;
  const mm = Number(p.slice(0, 2));
  const yy = Number(p.slice(2, 6));
  const lastDay = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return {
    from: `${yy}-${String(mm).padStart(2, "0")}-01`,
    to: `${yy}-${String(mm).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
  };
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const entityId = url.searchParams.get("entityId");
  const returnType = (url.searchParams.get("returnType") || "GSTR2B").toUpperCase() as GstReturnKind;
  const rawFrom = url.searchParams.get("from") || "";
  const rawTo = url.searchParams.get("to") || "";
  const periodLabel = url.searchParams.get("period") || "";
  const allPeriods = url.searchParams.get("allPeriods") === "1" || url.searchParams.get("allPeriods") === "true";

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

  // HSN Table 12 Drill-Down: returns exact contributing Sales / CN / Outward DN inventory lines for a clicked HSN (+ optional rate).
  if (url.searchParams.get("mode") === "hsn_drilldown") {
    const hsn = String(url.searchParams.get("hsn") || "").replace(/\s+/g, "").toUpperCase();
    if (!hsn) return NextResponse.json({ error: "hsn parameter required" }, { status: 400 });
    const rawRate = url.searchParams.get("rate");
    const rateFilter = rawRate !== null && rawRate !== "" && Number.isFinite(Number(rawRate)) ? Number(rawRate) : null;
    const dFrom = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : "";
    const dTo = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : "";

    const [entRows, dnOutRes] = await Promise.all([
      db
        .select({ gstin: entities.gstin })
        .from(entities)
        .where(scopedEntityId ? and(eq(entities.tenant_id, tenantId), eq(entities.id, scopedEntityId)) : eq(entities.tenant_id, tenantId))
        .limit(1),
      db
        .execute(sql`
          SELECT v.id
          FROM vouchers v
          INNER JOIN journal_lines jl ON jl.voucher_id = v.id
          INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
          WHERE v.tenant_id = ${tenantId}::uuid
            AND v.status = 'POSTED'
            AND v.voucher_type = 'DEBIT_NOTE'
            ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
          GROUP BY v.id
          HAVING COALESCE(SUM(CASE WHEN coa.account_group = 'REVENUE' THEN jl.credit ELSE 0 END), 0) > 0
        `)
        .catch(() => ({ rows: [] })),
    ]);
    const ownSt = String(entRows[0]?.gstin || "").trim().toUpperCase().slice(0, 2);
    const outDnRows = Array.isArray(dnOutRes)
      ? (dnOutRes as Array<{ id: string }>)
      : ((dnOutRes as { rows?: Array<{ id: string }> })?.rows ?? []);
    const outDnIds = outDnRows.map((x) => String(x.id));
    const dnClause =
      outDnIds.length > 0
        ? sql`OR (v.voucher_type = 'DEBIT_NOTE' AND v.id IN (${sql.join(outDnIds.map((id) => sql`${id}::uuid`), sql`, `)}))`
        : sql``;

    const baseWhere = sql`
      FROM vouchers v
      JOIN voucher_inventory_lines vil ON vil.voucher_id = v.id
      LEFT JOIN inventory_items ii ON ii.id = vil.item_id
      WHERE v.tenant_id = ${tenantId}::uuid
        ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
        AND v.status = 'POSTED'
        AND (v.voucher_type IN ('SALES', 'CREDIT_NOTE') ${dnClause})
        AND UPPER(REPLACE(COALESCE(NULLIF(TRIM(vil.hsn_code), ''), COALESCE(NULLIF(TRIM(ii.hsn_code), ''), 'NA')), ' ', '')) = ${hsn}
        ${rateFilter !== null ? sql`AND ABS(COALESCE(vil.gst_rate, ii.gst_rate, 0)::float8 - ${rateFilter}) < 0.01` : sql``}
        ${!allPeriods && dFrom ? sql`AND v.posting_date >= ${dFrom}` : sql``}
        ${!allPeriods && dTo ? sql`AND v.posting_date <= ${dTo}` : sql``}
    `;
    const igstExpr = sql`(CASE
      WHEN COALESCE(v.igst_amount, 0) > 0
        OR (LENGTH(TRIM(COALESCE(v.party_gstin, ''))) >= 2 AND ${ownSt} <> '' AND SUBSTRING(UPPER(TRIM(v.party_gstin)), 1, 2) <> ${ownSt})
        OR COALESCE(UPPER(TRIM(v.gst_return_section)), '') LIKE 'EXP%'
      THEN (CASE WHEN v.voucher_type = 'CREDIT_NOTE' THEN -COALESCE(vil.taxable_amount, 0) ELSE COALESCE(vil.taxable_amount, 0) END) * COALESCE(vil.gst_rate, ii.gst_rate, 0) / 100
      ELSE 0
    END)::float8`;
    const camtExpr = sql`(CASE
      WHEN NOT (
        COALESCE(v.igst_amount, 0) > 0
        OR (LENGTH(TRIM(COALESCE(v.party_gstin, ''))) >= 2 AND ${ownSt} <> '' AND SUBSTRING(UPPER(TRIM(v.party_gstin)), 1, 2) <> ${ownSt})
        OR COALESCE(UPPER(TRIM(v.gst_return_section)), '') LIKE 'EXP%'
      )
      THEN (CASE WHEN v.voucher_type = 'CREDIT_NOTE' THEN -COALESCE(vil.taxable_amount, 0) ELSE COALESCE(vil.taxable_amount, 0) END) * COALESCE(vil.gst_rate, ii.gst_rate, 0) / 200
      ELSE 0
    END)::float8`;

    const [hsnRes, aggRes] = await Promise.all([
      db.execute(sql`
        SELECT
          v.id AS voucher_id,
          v.voucher_number,
          v.voucher_type,
          v.posting_date,
          v.party_name,
          COALESCE(v.party_gstin, '') AS party_gstin,
          COALESCE(NULLIF(TRIM(ii.name), ''), NULLIF(TRIM(vil.item_name), ''), 'Item') AS item_name,
          COALESCE(NULLIF(TRIM(vil.hsn_code), ''), COALESCE(NULLIF(TRIM(ii.hsn_code), ''), 'NA')) AS hsn,
          COALESCE(NULLIF(TRIM(vil.unit_code), ''), COALESCE(NULLIF(TRIM(ii.unit), ''), 'NOS')) AS uqc,
          COALESCE(vil.gst_rate, ii.gst_rate, 0)::float8 AS gst_rate,
          (CASE WHEN v.voucher_type = 'CREDIT_NOTE' THEN -COALESCE(vil.qty, 0) ELSE COALESCE(vil.qty, 0) END)::float8 AS qty,
          (CASE WHEN v.voucher_type = 'CREDIT_NOTE' THEN -COALESCE(vil.taxable_amount, 0) ELSE COALESCE(vil.taxable_amount, 0) END)::float8 AS txval,
          ${igstExpr} AS iamt,
          ${camtExpr} AS camt
        ${baseWhere}
        ORDER BY v.posting_date DESC, v.voucher_number DESC
        LIMIT 500
      `),
      db.execute(sql`
        SELECT
          COUNT(*)::int AS total_lines,
          COALESCE(SUM(CASE WHEN v.voucher_type = 'CREDIT_NOTE' THEN -COALESCE(vil.qty, 0) ELSE COALESCE(vil.qty, 0) END), 0)::float8 AS total_qty,
          COALESCE(SUM(CASE WHEN v.voucher_type = 'CREDIT_NOTE' THEN -COALESCE(vil.taxable_amount, 0) ELSE COALESCE(vil.taxable_amount, 0) END), 0)::float8 AS total_txval,
          COALESCE(SUM(${igstExpr}), 0)::float8 AS total_igst,
          COALESCE(SUM(${camtExpr}), 0)::float8 AS total_cgst
        ${baseWhere}
      `),
    ]);

    const rawRows = Array.isArray(hsnRes)
      ? (hsnRes as Array<Record<string, unknown>>)
      : (hsnRes as { rows?: Array<Record<string, unknown>> })?.rows ?? [];
    const aggRow = (Array.isArray(aggRes) ? aggRes[0] : (aggRes as { rows?: Array<Record<string, unknown>> })?.rows?.[0]) as Record<string, unknown> | undefined;
    const lines = rawRows.map((r) => {
      const camt = Number(Number(r.camt || 0).toFixed(2));
      return {
        voucherId: String(r.voucher_id),
        voucherNumber: String(r.voucher_number || ""),
        voucherType: String(r.voucher_type || ""),
        postingDate: String(r.posting_date || ""),
        partyName: String(r.party_name || ""),
        partyGstin: String(r.party_gstin || ""),
        itemName: String(r.item_name || ""),
        hsn: String(r.hsn || ""),
        uqc: String(r.uqc || "NOS").toUpperCase(),
        gstRate: Number(Number(r.gst_rate || 0).toFixed(2)),
        qty: Number(Number(r.qty || 0).toFixed(2)),
        txval: Number(Number(r.txval || 0).toFixed(2)),
        iamt: Number(Number(r.iamt || 0).toFixed(2)),
        camt,
        samt: camt,
      };
    });
    const totalLines = Number(aggRow?.total_lines ?? lines.length);
    const totalCgst = Number(Number(aggRow?.total_cgst || 0).toFixed(2));
    return NextResponse.json({
      ok: true,
      hsn,
      rate: rateFilter,
      count: lines.length,
      totalLines,
      truncated: totalLines > lines.length,
      totals: {
        qty: Number(Number(aggRow?.total_qty || 0).toFixed(2)),
        txval: Number(Number(aggRow?.total_txval || 0).toFixed(2)),
        iamt: Number(Number(aggRow?.total_igst || 0).toFixed(2)),
        camt: totalCgst,
        samt: totalCgst,
      },
      lines,
    });
  }

  // Table 13 (Documents Issued) Drill-Down: returns every Posted + Cancelled voucher in a series.
  if (url.searchParams.get("mode") === "doc_drilldown") {
    const docType = String(url.searchParams.get("docType") || "").trim().toLowerCase();
    const dFrom = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : "";
    const dTo = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : "";
    const wantType = docType.includes("credit")
      ? "CREDIT_NOTE"
      : docType.includes("debit")
        ? "DEBIT_NOTE"
        : "SALES";

    let outDnClause = sql``;
    if (wantType === "DEBIT_NOTE") {
      const dnOutRes = await db
        .execute(sql`
          SELECT v.id
          FROM vouchers v
          INNER JOIN journal_lines jl ON jl.voucher_id = v.id
          INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
          WHERE v.tenant_id = ${tenantId}::uuid
            AND v.voucher_type = 'DEBIT_NOTE'
            ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
          GROUP BY v.id
          HAVING COALESCE(SUM(CASE WHEN coa.account_group = 'REVENUE' THEN jl.credit ELSE 0 END), 0) > 0
        `)
        .catch(() => ({ rows: [] }));
      const outDnRows = Array.isArray(dnOutRes)
        ? (dnOutRes as Array<{ id: string }>)
        : ((dnOutRes as { rows?: Array<{ id: string }> })?.rows ?? []);
      const outDnIds = outDnRows.map((x) => String(x.id));
      if (outDnIds.length === 0) {
        return NextResponse.json({
          ok: true, docType: wantType, count: 0, totalCount: 0, activeCount: 0, cancelledCount: 0,
          truncated: false, totals: { txval: 0, tax: 0, total: 0 }, lines: [],
        });
      }
      outDnClause = sql`AND v.id IN (${sql.join(outDnIds.map((id) => sql`${id}::uuid`), sql`, `)})`;
    }

    const baseDocWhere = sql`
      FROM vouchers v
      WHERE v.tenant_id = ${tenantId}::uuid
        ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
        AND v.voucher_type = ${wantType}
        AND v.status IN ('POSTED', 'CANCELLED')
        ${outDnClause}
        ${!allPeriods && dFrom ? sql`AND v.posting_date >= ${dFrom}` : sql``}
        ${!allPeriods && dTo ? sql`AND v.posting_date <= ${dTo}` : sql``}
    `;
    const [docRes, aggRes] = await Promise.all([
      db.execute(sql`
        SELECT
          v.id AS voucher_id,
          v.voucher_number,
          v.voucher_type,
          v.status,
          v.posting_date,
          v.party_name,
          COALESCE(v.party_gstin, '') AS party_gstin,
          COALESCE(v.taxable_amount, 0)::float8 AS txval,
          COALESCE(v.gst_amount, 0)::float8 AS tax,
          COALESCE(v.total_amount, 0)::float8 AS total
        ${baseDocWhere}
        ORDER BY v.posting_date DESC, v.voucher_number DESC
        LIMIT 500
      `),
      db.execute(sql`
        SELECT
          COUNT(*)::int AS total_count,
          COUNT(*) FILTER (WHERE v.status = 'POSTED')::int AS active_count,
          COUNT(*) FILTER (WHERE v.status = 'CANCELLED')::int AS cancelled_count,
          COALESCE(SUM(CASE WHEN v.status = 'POSTED' THEN COALESCE(v.taxable_amount, 0) ELSE 0 END), 0)::float8 AS txval,
          COALESCE(SUM(CASE WHEN v.status = 'POSTED' THEN COALESCE(v.gst_amount, 0) ELSE 0 END), 0)::float8 AS tax,
          COALESCE(SUM(CASE WHEN v.status = 'POSTED' THEN COALESCE(v.total_amount, 0) ELSE 0 END), 0)::float8 AS total
        ${baseDocWhere}
      `),
    ]);
    const rawRows = Array.isArray(docRes)
      ? (docRes as Array<Record<string, unknown>>)
      : (docRes as { rows?: Array<Record<string, unknown>> })?.rows ?? [];
    const aggRow = (Array.isArray(aggRes) ? aggRes[0] : (aggRes as { rows?: Array<Record<string, unknown>> })?.rows?.[0]) as Record<string, unknown> | undefined;
    const lines = rawRows.map((r) => ({
      voucherId: String(r.voucher_id),
      voucherNumber: String(r.voucher_number || ""),
      voucherType: String(r.voucher_type || ""),
      status: String(r.status || ""),
      postingDate: String(r.posting_date || ""),
      partyName: String(r.party_name || ""),
      partyGstin: String(r.party_gstin || ""),
      txval: Number(Number(r.txval || 0).toFixed(2)),
      tax: Number(Number(r.tax || 0).toFixed(2)),
      total: Number(Number(r.total || 0).toFixed(2)),
    }));
    const totalCount = Number(aggRow?.total_count ?? lines.length);
    return NextResponse.json({
      ok: true,
      docType: wantType,
      count: lines.length,
      totalCount,
      activeCount: Number(aggRow?.active_count ?? 0),
      cancelledCount: Number(aggRow?.cancelled_count ?? 0),
      truncated: totalCount > lines.length,
      totals: {
        txval: Number(Number(aggRow?.txval || 0).toFixed(2)),
        tax: Number(Number(aggRow?.tax || 0).toFixed(2)),
        total: Number(Number(aggRow?.total || 0).toFixed(2)),
      },
      lines,
    });
  }

  // Table 8 (Nil / Exempt / Non-GST) Drill-Down: returns contributing zero-GST outward vouchers.
  if (url.searchParams.get("mode") === "nil_drilldown") {
    const splyType = String(url.searchParams.get("splyType") || "ALL").trim().toUpperCase();
    const dFrom = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom) ? rawFrom : "";
    const dTo = /^\d{4}-\d{2}-\d{2}$/.test(rawTo) ? rawTo : "";
    const [entRows, dnOutRes] = await Promise.all([
      db
        .select({ gstin: entities.gstin })
        .from(entities)
        .where(scopedEntityId ? and(eq(entities.tenant_id, tenantId), eq(entities.id, scopedEntityId)) : eq(entities.tenant_id, tenantId))
        .limit(1),
      db
        .execute(sql`
          SELECT v.id
          FROM vouchers v
          INNER JOIN journal_lines jl ON jl.voucher_id = v.id
          INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
          WHERE v.tenant_id = ${tenantId}::uuid
            AND v.status = 'POSTED'
            AND v.voucher_type = 'DEBIT_NOTE'
            ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
          GROUP BY v.id
          HAVING COALESCE(SUM(CASE WHEN coa.account_group = 'REVENUE' THEN jl.credit ELSE 0 END), 0) > 0
        `)
        .catch(() => ({ rows: [] })),
    ]);
    const ownSt = String(entRows[0]?.gstin || "").trim().toUpperCase().slice(0, 2);
    const outDnRows = Array.isArray(dnOutRes)
      ? (dnOutRes as Array<{ id: string }>)
      : ((dnOutRes as { rows?: Array<{ id: string }> })?.rows ?? []);
    const outDnIds = outDnRows.map((x) => String(x.id));
    const dnClause =
      outDnIds.length > 0
        ? sql`OR (v.voucher_type = 'DEBIT_NOTE' AND v.id IN (${sql.join(outDnIds.map((id) => sql`${id}::uuid`), sql`, `)}))`
        : sql``;

    const nilRes = await db.execute(sql`
      SELECT
        v.id AS voucher_id,
        v.voucher_number,
        v.voucher_type,
        v.posting_date,
        v.party_name,
        COALESCE(v.party_gstin, '') AS party_gstin,
        COALESCE(v.gst_return_section, '') AS section,
        (CASE WHEN v.voucher_type = 'CREDIT_NOTE' THEN -COALESCE(v.taxable_amount, 0) ELSE COALESCE(v.taxable_amount, 0) END)::float8 AS txval
      FROM vouchers v
      WHERE v.tenant_id = ${tenantId}::uuid
        ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
        AND v.status = 'POSTED'
        AND (v.voucher_type IN ('SALES', 'CREDIT_NOTE') ${dnClause})
        AND COALESCE(v.gst_amount, 0) = 0
        AND COALESCE(v.taxable_amount, 0) > 0
        AND UPPER(COALESCE(v.gst_return_section, '')) NOT LIKE 'EXP%'
        AND COALESCE(TRIM(v.shipping_bill_no), '') = ''
        ${!allPeriods && dFrom ? sql`AND v.posting_date >= ${dFrom}` : sql``}
        ${!allPeriods && dTo ? sql`AND v.posting_date <= ${dTo}` : sql``}
      ORDER BY v.posting_date DESC, v.voucher_number DESC
      LIMIT 500
    `);
    const rawRows = Array.isArray(nilRes)
      ? (nilRes as Array<Record<string, unknown>>)
      : (nilRes as { rows?: Array<Record<string, unknown>> })?.rows ?? [];
    const lines = rawRows
      .map((r) => {
        const pGstin = String(r.party_gstin || "").trim().toUpperCase();
        const isReg = pGstin.length >= 15;
        const isInter = Boolean(ownSt && pGstin.length >= 2 && pGstin.slice(0, 2) !== ownSt);
        const rowSply = isInter ? (isReg ? "INTRB2B" : "INTRB2C") : isReg ? "INTRAB2B" : "INTRAB2C";
        const sec = String(r.section || "").toUpperCase();
        const supplyBucket = sec.includes("NON") ? "NON_GST" : sec.includes("EXEMP") ? "EXEMPT" : "NIL";
        return {
          voucherId: String(r.voucher_id),
          voucherNumber: String(r.voucher_number || ""),
          voucherType: String(r.voucher_type || ""),
          postingDate: String(r.posting_date || ""),
          partyName: String(r.party_name || ""),
          partyGstin: pGstin,
          splyType: rowSply,
          supplyBucket,
          txval: Number(Number(r.txval || 0).toFixed(2)),
        };
      })
      .filter((x) => splyType === "ALL" || x.splyType === splyType);
    const totalTxval = Number(lines.reduce((s, x) => s + x.txval, 0).toFixed(2));
    return NextResponse.json({
      ok: true,
      splyType,
      count: lines.length,
      totalTxval,
      lines,
    });
  }

  const hasValidFrom = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom);
  const hasValidTo = /^\d{4}-\d{2}-\d{2}$/.test(rawTo);
  const hasValidPeriod = /^(0[1-9]|1[0-2])\d{4}$/.test(periodLabel);
  const periodBounds = hasValidPeriod ? mmYyyyToBounds(periodLabel) : null;
  const from = allPeriods ? "" : hasValidFrom ? rawFrom : periodBounds?.from || "";
  const to = allPeriods ? "" : hasValidTo ? rawTo : periodBounds?.to || "";

  const vConds = [eq(vouchers.tenant_id, tenantId)];
  if (scopedEntityId) vConds.push(eq(vouchers.entity_id, scopedEntityId));
  if (from) vConds.push(gte(vouchers.posting_date, from));
  if (to) vConds.push(lte(vouchers.posting_date, to));

  const pConds = [eq(gstPortalRecords.tenant_id, tenantId)];
  if (scopedEntityId) pConds.push(eq(gstPortalRecords.entity_id, scopedEntityId));
  if (!allPeriods) {
    if (hasValidPeriod) {
      pConds.push(eq(gstPortalRecords.ret_period, periodLabel));
    } else if (from && to) {
      const rangeMonths = expandIsoMonthsMmYyyy(from, to, 120);
      if (rangeMonths.length > 0) pConds.push(inArray(gstPortalRecords.ret_period, rangeMonths));
    }
  }

  const eConds = [eq(entities.tenant_id, tenantId)];
  if (scopedEntityId) eConds.push(eq(entities.id, scopedEntityId));

  const [vRows, portalRows, parties, entityRows, dnDirRes, glTaxRes, availVchRes, availPortalRes] = await Promise.all([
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
          ${from ? sql`AND v.posting_date >= ${from}` : sql``}
          ${to ? sql`AND v.posting_date <= ${to}` : sql``}
        GROUP BY v.id
        HAVING COALESCE(SUM(CASE WHEN coa.name ~* '\\m(igst|cgst|sgst|utgst|cess)\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|\\m(igst|cgst|sgst|utgst)\\s*\\d)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0) > 0
          AND (
            MIN(v.voucher_type) <> 'JOURNAL'
            OR (
              COALESCE(MIN(v.party_gstin), '') <> ''
              AND COALESCE(SUM(CASE WHEN coa.name ~* '\\m(igst|cgst|sgst|utgst|cess)\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* 'input') THEN jl.debit ELSE 0 END), 0) > 0
              AND COALESCE(SUM(CASE WHEN (coa.account_group IN ('EXPENSE','REVENUE') OR coa.sub_group ~* '(fixed asset|purchase|sales)') AND coa.name !~* 'round\\s*off' AND coa.name !~* '\\m(igst|cgst|sgst|utgst|cess)\\M' THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0) > 0
            )
          )
      `)
      .catch(() => ({ rows: [] })),
    db
      .execute(sql`
        SELECT DISTINCT SUBSTRING(v.posting_date, 6, 2) || SUBSTRING(v.posting_date, 1, 4) AS p
        FROM vouchers v
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND LENGTH(v.posting_date) >= 7
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
      `)
      .catch(() => ({ rows: [] })),
    db
      .execute(sql`
        SELECT DISTINCT gp.ret_period AS p
        FROM gst_portal_records gp
        WHERE gp.tenant_id = ${tenantId}::uuid
          AND LENGTH(gp.ret_period) = 6
          ${scopedEntityId ? sql`AND gp.entity_id = ${scopedEntityId}::uuid` : sql``}
      `)
      .catch(() => ({ rows: [] })),
  ]);

  const dnDirMap = new Map<string, "OUTWARD" | "INWARD" | "OTHER">();
  for (const r of (dnDirRes.rows ?? []) as Array<{ id: string; dir: string }>) {
    const dir = r.dir === "OUTWARD" || r.dir === "INWARD" ? r.dir : "OTHER";
    dnDirMap.set(String(r.id), dir);
  }

  const glTaxSplits = new Map<string, { taxable: number; igst: number; cgst: number; sgst: number; cess: number; taxTotal: number }>();
  for (const r of (glTaxRes.rows ?? []) as Array<{ id: string; igst: string; cgst: string; sgst: string; cess: string; base_amt: string }>) {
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

  const availPeriodSet = new Set<string>();
  for (const r of (availVchRes.rows ?? []) as Array<{ p?: string }>) {
    if (r.p && /^(0[1-9]|1[0-2])\d{4}$/.test(r.p)) availPeriodSet.add(r.p);
  }
  for (const r of (availPortalRes.rows ?? []) as Array<{ p?: string }>) {
    if (r.p && /^(0[1-9]|1[0-2])\d{4}$/.test(r.p)) availPeriodSet.add(r.p);
  }
  const availablePeriods = Array.from(availPeriodSet).sort((a, b) => {
    const ka = Number(a.slice(2, 6)) * 12 + Number(a.slice(0, 2));
    const kb = Number(b.slice(2, 6)) * 12 + Number(b.slice(0, 2));
    return ka - kb;
  });

  const ownGstin = entityRows[0]?.gstin ?? null;
  const primaryEnt = scopedEntityId ? entityRows[0] : null;
  let entityFlagsObj: Record<string, unknown> | null = null;
  if (primaryEnt?.feature_flags) {
    try {
      const p = JSON.parse(primaryEnt.feature_flags);
      if (p && typeof p === "object") entityFlagsObj = p as Record<string, unknown>;
    } catch {
      entityFlagsObj = null;
    }
  }
  const { regDateIso: gstRegistrationDate, source: gstRegistrationDateSource } =
    primaryEnt && ownGstin && /^[0-9A-Z]{15}$/i.test(ownGstin.trim())
      ? await resolveEntityGstRegistrationDate({
          entityId: primaryEnt.id,
          gstin: ownGstin,
          existingFlags: entityFlagsObj,
          allowLookup: Boolean(process.env.GSTIN_API_KEY),
        })
      : { regDateIso: "", source: "NONE" as const };

  // Strict selected-period guard for mid-month custom date ranges:
  // drop any portal invoice whose parsed invoice date (idt) falls outside [from, to].
  const strictPortalRows =
    !allPeriods && from && to
      ? portalRows.filter((p) => {
          const rawIdt = String(p.idt || "").trim();
          const iso = /^\d{4}-\d{2}-\d{2}$/.test(rawIdt)
            ? rawIdt
            : /^\d{2}[-/]\d{2}[-/]\d{4}$/.test(rawIdt)
              ? `${rawIdt.slice(6, 10)}-${rawIdt.slice(3, 5)}-${rawIdt.slice(0, 2)}`
              : "";
          if (!iso) return true; // Keep if portal omitted idt (already filtered by ret_period MMYYYY)
          return iso >= from && iso <= to;
        })
      : portalRows;

  const report = buildGstReconReport({
    returnType,
    periodLabel: allPeriods ? "All Periods" : periodLabel || (from && to ? `${from} to ${to}` : "All Periods"),
    ownGstin,
    vouchers: vRows,
    portalRecords: strictPortalRows,
    partyProfiles: parties,
    debitNoteDirections: dnDirMap,
    glTaxSplits,
  });

  const gstr3bMonthsAllowed =
    !allPeriods && from && to ? new Set(expandIsoMonthsMmYyyy(from, to, 120)) : null;

  const outwardDnIds = Array.from(dnDirMap.entries())
    .filter(([, dir]) => dir === "OUTWARD")
    .map(([id]) => id);
  const dnInwardClause =
    outwardDnIds.length > 0
      ? sql`OR (v.voucher_type = 'DEBIT_NOTE' AND v.id IN (${sql.join(outwardDnIds.map((id) => sql`${id}::uuid`), sql`, `)}))`
      : sql``;

  const [reportGstr9And9c, staticCacheStatus, allGstr3bSummaries, portalGstr1Extras, booksHsnRes] = await Promise.all([
    Promise.resolve(
      buildGstr9And9cArchitecture({
        vouchers: vRows,
        portalRecords: strictPortalRows,
        debitNoteDirections: dnDirMap,
      })
    ),
    getVerifiedStaticPortalCacheMap(tenantId, scopedEntityId),
    getLatestGstr3bSummaries(tenantId, scopedEntityId),
    returnType === "GSTR1" || returnType === "GSTR1A"
      ? getGstr1ExtraTablesFromSnapshots(tenantId, scopedEntityId, returnType, gstr3bMonthsAllowed)
      : Promise.resolve(null),
    returnType === "GSTR1" || returnType === "GSTR1A"
      ? (() => {
          const ownSt = (ownGstin || "").trim().toUpperCase().slice(0, 2);
          return db
            .execute(sql`
              SELECT
                COALESCE(NULLIF(TRIM(vil.hsn_code), ''), COALESCE(NULLIF(TRIM(ii.hsn_code), ''), 'NA')) AS hsn,
                MAX(COALESCE(NULLIF(TRIM(ii.name), ''), '')) AS item_desc,
                COALESCE(NULLIF(TRIM(vil.unit_code), ''), COALESCE(NULLIF(TRIM(ii.unit), ''), 'NOS')) AS uqc,
                COALESCE(vil.gst_rate, ii.gst_rate, 0)::float8 AS gst_rate,
                COALESCE(SUM(CASE WHEN v.voucher_type = 'CREDIT_NOTE' THEN -COALESCE(vil.qty, 0) ELSE COALESCE(vil.qty, 0) END), 0)::float8 AS qty,
                COALESCE(SUM(CASE WHEN v.voucher_type = 'CREDIT_NOTE' THEN -COALESCE(vil.taxable_amount, 0) ELSE COALESCE(vil.taxable_amount, 0) END), 0)::float8 AS txval,
                COALESCE(SUM(
                  CASE
                    WHEN COALESCE(v.igst_amount, 0) > 0
                      OR (LENGTH(TRIM(COALESCE(v.party_gstin, ''))) >= 2 AND ${ownSt} <> '' AND SUBSTRING(UPPER(TRIM(v.party_gstin)), 1, 2) <> ${ownSt})
                      OR COALESCE(UPPER(TRIM(v.gst_return_section)), '') LIKE 'EXP%'
                    THEN (CASE WHEN v.voucher_type = 'CREDIT_NOTE' THEN -COALESCE(vil.taxable_amount, 0) ELSE COALESCE(vil.taxable_amount, 0) END) * COALESCE(vil.gst_rate, ii.gst_rate, 0) / 100
                    ELSE 0
                  END
                ), 0)::float8 AS iamt,
                COALESCE(SUM(
                  CASE
                    WHEN NOT (
                      COALESCE(v.igst_amount, 0) > 0
                      OR (LENGTH(TRIM(COALESCE(v.party_gstin, ''))) >= 2 AND ${ownSt} <> '' AND SUBSTRING(UPPER(TRIM(v.party_gstin)), 1, 2) <> ${ownSt})
                      OR COALESCE(UPPER(TRIM(v.gst_return_section)), '') LIKE 'EXP%'
                    )
                    THEN (CASE WHEN v.voucher_type = 'CREDIT_NOTE' THEN -COALESCE(vil.taxable_amount, 0) ELSE COALESCE(vil.taxable_amount, 0) END) * COALESCE(vil.gst_rate, ii.gst_rate, 0) / 200
                    ELSE 0
                  END
                ), 0)::float8 AS camt
              FROM vouchers v
              JOIN voucher_inventory_lines vil ON vil.voucher_id = v.id
              LEFT JOIN inventory_items ii ON ii.id = vil.item_id
              WHERE v.tenant_id = ${tenantId}::uuid
                ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
                AND v.status = 'POSTED'
                AND (v.voucher_type IN ('SALES', 'CREDIT_NOTE') ${dnInwardClause})
                ${from ? sql`AND v.posting_date >= ${from}` : sql``}
                ${to ? sql`AND v.posting_date <= ${to}` : sql``}
              GROUP BY 1, 3, 4
              ORDER BY txval DESC
              LIMIT 400
            `)
            .catch((err) => {
              console.error("[reconciliation] booksHsn query failed:", err instanceof Error ? err.message : err);
              return { rows: [] };
            });
        })()
      : Promise.resolve({ rows: [] }),
  ]);

  const gstr3bSummaries = gstr3bMonthsAllowed
    ? allGstr3bSummaries.filter((s) => gstr3bMonthsAllowed.has(s.retPeriod))
    : allGstr3bSummaries;

  // Build Books monthly 3B-equivalent summary (Outward Tax, ITC, RCM) for Books ↔ GSTR-3B ↔ 5-Ledger Recon
  const monthlyMap = new Map<string, BooksMonthly3bSummary>();
  const r2n = (n: number) => Number((Number.isFinite(n) ? n : 0).toFixed(2));
  for (const v of vRows) {
    if (v.status !== "POSTED") continue;
    const pDate = String(v.posting_date || "");
    if (!/^\d{4}-\d{2}-\d{2}/.test(pDate)) continue;
    const period = `${pDate.slice(5, 7)}${pDate.slice(0, 4)}`;
    const cur = monthlyMap.get(period) ?? {
      period,
      outwardTaxable: 0,
      outwardIgst: 0,
      outwardCgst: 0,
      outwardSgst: 0,
      outwardTaxTotal: 0,
      itcIgst: 0,
      itcCgst: 0,
      itcSgst: 0,
      itcTotal: 0,
      rcmTaxTotal: 0,
      salesCount: 0,
      purchaseCount: 0,
    };
    const gl = glTaxSplits.get(v.id);
    const vIgst = Number(v.igst_amount || 0) || gl?.igst || 0;
    const vCgst = Number(v.cgst_amount || 0) || gl?.cgst || 0;
    const vSgst = Number(v.sgst_amount || 0) || gl?.sgst || 0;
    const vCess = Number(v.cess_amount || 0) || gl?.cess || 0;
    const vTax = Number(v.gst_amount || 0) || vIgst + vCgst + vSgst + vCess;
    const vTxbl = Number(v.taxable_amount || 0) || gl?.taxable || 0;
    const isDnOut = v.voucher_type === "DEBIT_NOTE" && dnDirMap.get(v.id) === "OUTWARD";
    const isDnIn = v.voucher_type === "DEBIT_NOTE" && !isDnOut;
    const isRcm =
      Boolean(v.is_rcm) ||
      String(v.gst_return_section || "").toUpperCase().includes("RCM");

    if (v.voucher_type === "SALES" || v.voucher_type === "CREDIT_NOTE" || isDnOut) {
      const sign = v.voucher_type === "CREDIT_NOTE" ? -1 : 1;
      cur.outwardTaxable = r2n(cur.outwardTaxable + sign * vTxbl);
      cur.outwardIgst = r2n(cur.outwardIgst + sign * vIgst);
      cur.outwardCgst = r2n(cur.outwardCgst + sign * vCgst);
      cur.outwardSgst = r2n(cur.outwardSgst + sign * vSgst);
      cur.outwardTaxTotal = r2n(cur.outwardTaxTotal + sign * vTax);
      if (v.voucher_type === "SALES") cur.salesCount += 1;
    } else if (v.voucher_type === "PURCHASE" || isDnIn || v.voucher_type === "EXPENSE" || (v.voucher_type === "JOURNAL" && gl)) {
      const sign = isDnIn ? -1 : 1;
      cur.itcIgst = r2n(cur.itcIgst + sign * vIgst);
      cur.itcCgst = r2n(cur.itcCgst + sign * vCgst);
      cur.itcSgst = r2n(cur.itcSgst + sign * vSgst);
      cur.itcTotal = r2n(cur.itcTotal + sign * vTax);
      if (isRcm && vTax > 0) cur.rcmTaxTotal = r2n(cur.rcmTaxTotal + vTax);
      if (v.voucher_type === "PURCHASE") cur.purchaseCount += 1;
    }
    monthlyMap.set(period, cur);
  }
  const booksMonthlySummary = Array.from(monthlyMap.values()).sort((a, b) =>
    (b.period.slice(2) + b.period.slice(0, 2)).localeCompare(a.period.slice(2) + a.period.slice(0, 2))
  );

  // Build Books Table 13 (Documents Issued + gap detection) & Table 8 (Nil/Exempt)
  let gstr1ExtraTables: {
    returnType: "GSTR1" | "GSTR1A";
    portal: NonNullable<typeof portalGstr1Extras>;
    booksHsn: Array<{ hsn: string; desc: string; uqc: string; gstRate: number; qty: number; txval: number; iamt: number; camt: number; samt: number; csamt: number }>;
    booksDocSummary: Array<{
      docType: string;
      fromNo: string;
      toNo: string;
      totalNum: number;
      cancelled: number;
      netIssued: number;
      missingGapsCount: number;
      missingGapsSample: string[];
    }>;
    booksNilSummary: NilSummaryInput[];
  } | null = null;
  if ((returnType === "GSTR1" || returnType === "GSTR1A") && portalGstr1Extras) {
    const rawHsnRows = Array.isArray(booksHsnRes)
      ? (booksHsnRes as Array<Record<string, unknown>>)
      : (booksHsnRes as { rows?: Array<Record<string, unknown>> })?.rows ?? [];
    const booksHsn = rawHsnRows.map((hr) => {
      const camt = Number(Number(hr.camt || 0).toFixed(2));
      return {
        hsn: String(hr.hsn || "NA"),
        desc: String(hr.item_desc || "").trim(),
        uqc: String(hr.uqc || "NOS").toUpperCase(),
        gstRate: Number(Number(hr.gst_rate || 0).toFixed(2)),
        qty: Number(Number(hr.qty || 0).toFixed(2)),
        txval: Number(Number(hr.txval || 0).toFixed(2)),
        iamt: Number(Number(hr.iamt || 0).toFixed(2)),
        camt,
        samt: camt,
        csamt: 0,
      };
    });
    const ownStCode = (ownGstin || "").trim().toUpperCase().slice(0, 2);
    const docGroups = new Map<string, { nums: string[]; total: number; cancelled: number }>();
    const nilGroups = new Map<string, NilSummaryInput>();
    for (const v of vRows) {
      if (!["SALES", "CREDIT_NOTE", "DEBIT_NOTE"].includes(v.voucher_type)) continue;
      if (v.voucher_type === "DEBIT_NOTE" && dnDirMap.get(v.id) !== "OUTWARD") continue;
      const lbl =
        v.voucher_type === "SALES"
          ? "Invoices for outward supply"
          : v.voucher_type === "CREDIT_NOTE"
            ? "Credit Note"
            : "Debit Note";
      const cur = docGroups.get(lbl) ?? { nums: [], total: 0, cancelled: 0 };
      if (v.voucher_number) cur.nums.push(String(v.voucher_number));
      cur.total += 1;
      if (v.status === "CANCELLED") cur.cancelled += 1;
      docGroups.set(lbl, cur);

      if (v.status === "POSTED") {
        const sec = String(v.gst_return_section || "").toUpperCase();
        const gl = glTaxSplits.get(v.id);
        const gstTot = Number(v.gst_amount || 0) || gl?.taxTotal || 0;
        const txbl = Number(v.taxable_amount || 0) || gl?.taxable || 0;
        if (gstTot === 0 && txbl > 0 && !sec.startsWith("EXP") && !v.shipping_bill_no) {
          const pGstin = String(v.party_gstin || "").trim().toUpperCase();
          const isReg = pGstin.length >= 15;
          const isInter = Boolean(ownStCode && pGstin.length >= 2 && pGstin.slice(0, 2) !== ownStCode);
          const splyType = isInter
            ? isReg ? "INTRB2B" : "INTRB2C"
            : isReg ? "INTRAB2B" : "INTRAB2C";
          const nCur = nilGroups.get(splyType) ?? { splyType, nilAmt: 0, exemptAmt: 0, nonGstAmt: 0 };
          const sign = v.voucher_type === "CREDIT_NOTE" ? -1 : 1;
          if (sec.includes("NON")) nCur.nonGstAmt = r2n(nCur.nonGstAmt + sign * txbl);
          else if (sec.includes("EXEMP")) nCur.exemptAmt = r2n(nCur.exemptAmt + sign * txbl);
          else nCur.nilAmt = r2n(nCur.nilAmt + sign * txbl);
          nilGroups.set(splyType, nCur);
        }
      }
    }
    const booksDocSummary = Array.from(docGroups.entries()).map(([docType, g]) => {
      const sorted = [...g.nums].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      const gaps = detectDocSequenceGaps(sorted);
      return {
        docType,
        fromNo: sorted[0] || "—",
        toNo: sorted[sorted.length - 1] || "—",
        totalNum: g.total,
        cancelled: g.cancelled,
        netIssued: Math.max(0, g.total - g.cancelled),
        missingGapsCount: gaps.missingGapsCount,
        missingGapsSample: gaps.missingGapsSample,
      };
    });
    gstr1ExtraTables = {
      returnType,
      portal: portalGstr1Extras,
      booksHsn,
      booksDocSummary,
      booksNilSummary: Array.from(nilGroups.values()),
    };
  }

  return NextResponse.json({
    ok: true,
    report,
    gstr9And9c: reportGstr9And9c,
    portalRecordsCount: strictPortalRows.length,
    availablePeriods,
    staticCacheStatus,
    gstr3bSummaries,
    booksMonthlySummary,
    gstr1ExtraTables,
    appliedScope: allPeriods ? "ALL_PERIODS" : hasValidPeriod ? periodLabel : "DATE_RANGE",
    gstRegistrationDate,
    gstRegistrationDateSource,
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await ensureErpSchemaReady();

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const tenantId = typeof body?.tenantId === "string" ? body.tenantId : "";
  const entityId = typeof body?.entityId === "string" ? body.entityId : "";
  if (!tenantId || !UUID_RE.test(tenantId) || !entityId || !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid tenantId and entityId UUIDs required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  if (body?.action === "import_portal_json") {
    const allowedReturnTypes = new Set([
      "GSTR2B",
      "GSTR2A",
      "GSTR1",
      "GSTR1A",
      "GSTR3B",
      "GSTR9",
      "GSTR9C",
      "IMS",
      "CMP08",
      "GSTR4",
      "GSTR4Q",
      "GSTR5",
      "GSTR5A",
      "GSTR6",
      "GSTR7",
      "GSTR8",
      "GSTR10",
      "GSTR11",
      "ITC01",
      "ITC03",
      "ITC04",
    ]);
    const rawRetType = String(body.returnType || "GSTR2B").toUpperCase();
    const returnType = (allowedReturnTypes.has(rawRetType) ? rawRetType : "GSTR2B") as
      | "GSTR1"
      | "GSTR1A"
      | "GSTR2A"
      | "GSTR2B"
      | "GSTR3B"
      | "GSTR9"
      | "GSTR9C"
      | "IMS"
      | "CMP08"
      | "GSTR4"
      | "GSTR4Q"
      | "GSTR5"
      | "GSTR5A"
      | "GSTR6"
      | "GSTR7"
      | "GSTR8"
      | "GSTR10"
      | "GSTR11"
      | "ITC01"
      | "ITC03"
      | "ITC04";
    const rawRetPeriod = String(body.retPeriod || "").trim();
    if (rawRetPeriod && !/^(0[1-9]|1[0-2])\d{4}$/.test(rawRetPeriod)) {
      return NextResponse.json({ error: "retPeriod must be MMYYYY format (e.g. 042026)." }, { status: 400 });
    }
    const retPeriod =
      rawRetPeriod || toMmYyyy(new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10));
    let rawJsonPayload = body.portalJson;
    if (typeof rawJsonPayload === "string") {
      if (rawJsonPayload.length > 10 * 1024 * 1024) {
        return NextResponse.json({ error: "Portal JSON payload exceeds 10 MB limit." }, { status: 413 });
      }
      try {
        rawJsonPayload = JSON.parse(rawJsonPayload);
      } catch {
        return NextResponse.json({ error: "Invalid portal JSON format." }, { status: 400 });
      }
    }

    // Always archive the raw official JSON snapshot in PostgreSQL (powers HSN, Doc Summary, 3B, 9, 9C & SHA-256 static lock!)
    const { runWithGstApiContext } = await import("@/lib/gst-api-usage");
    const snapId = await runWithGstApiContext(
      {
        tenantId,
        entityId,
        userId: user.id,
        userEmail: user.email || "",
        action: `import_portal_json_${returnType.toLowerCase()}`,
        returnType,
        retPeriod,
        isTestMode: false,
        sourceRoute: "api/gst/reconciliation",
      },
      () =>
        saveGstPortalApiSnapshot({
          apiPath: `/offline-import/${returnType.toLowerCase()}`,
          httpMethod: "POST",
          httpStatus: 200,
          ok: true,
          isTestMode: false,
          requestBody: { ret_period: retPeriod, returnType, source: "OFFLINE_JSON" },
          responseData: rawJsonPayload,
        })
    );

    const invoiceBackedTypes = new Set(["GSTR1", "GSTR1A", "GSTR2A", "GSTR2B", "IMS"]);
    if (!invoiceBackedTypes.has(returnType)) {
      return NextResponse.json({
        ok: true,
        returnType,
        retPeriod,
        snapshotSaved: Boolean(snapId),
        insertedCount: 0,
        matchedCount: 0,
        portalOnlyCount: 0,
        summarySaved: true,
      });
    }

    const persisted = await persistPortalReturnRowsToDb({
      tenantId,
      entityId,
      returnType: returnType as "GSTR1" | "GSTR1A" | "GSTR2A" | "GSTR2B" | "IMS",
      retPeriod,
      payload: rawJsonPayload,
      replaceMode: "PERIOD",
    });

    return NextResponse.json({
      ok: true,
      returnType,
      retPeriod,
      snapshotSaved: Boolean(snapId),
      insertedCount: persisted.insertedCount,
      matchedCount: persisted.matchedCount,
      portalOnlyCount: Math.max(0, persisted.insertedCount - persisted.matchedCount),
      sections: persisted.sections,
    });
  }

  if (body?.action === "resolve_uncertain") {
    const voucherId = String(body.voucherId || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(voucherId)) {
      return NextResponse.json({ error: "Valid voucherId UUID required" }, { status: 400 });
    }

    const [targetVch] = await db
      .select({ id: vouchers.id, posting_date: vouchers.posting_date })
      .from(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .limit(1);
    if (!targetVch) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });

    const [ent] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (ent) {
      const ef = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
      if (ef.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) && targetVch.posting_date <= ef.booksLockedUntil) {
        return NextResponse.json(
          {
            error: `SAP OB52 Period Lock: Books for ${ent.name} are frozen up to ${ef.booksLockedUntil}. Cannot modify GST metadata on voucher dated ${targetVch.posting_date}.`,
          },
          { status: 403 }
        );
      }
    }

    const updates: Partial<typeof vouchers.$inferInsert> = {
      gst_uncertain_reason: "",
      gst_recon_status: "PENDING",
    };
    if (typeof body.partyGstin === "string") updates.party_gstin = body.partyGstin.trim().toUpperCase().slice(0, 15);
    if (typeof body.placeOfSupply === "string") updates.place_of_supply = body.placeOfSupply.trim();
    if (typeof body.billOfEntryNo === "string") {
      updates.bill_of_entry_no = body.billOfEntryNo.trim();
      if (body.billOfEntryNo.trim()) updates.is_import = true;
    }
    if (typeof body.portCode === "string") updates.port_code = body.portCode.trim().toUpperCase();
    if (typeof body.isEligibleForItc === "boolean") updates.is_eligible_for_itc = body.isEligibleForItc;
    if (body.markExcluded === true) {
      updates.gst_return_section = "EXCLUDED";
      updates.gst_recon_status = "NOT_APPLICABLE";
    }

    const [updated] = await db
      .update(vouchers)
      .set(updates)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .returning();

    if (!updated) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
    return NextResponse.json({ ok: true, voucher: updated });
  }

  if (body?.action === "set_effective_date") {
    const voucherId = String(body.voucherId || "");
    const effDate = String(body.effectiveDate || "").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(voucherId) || !/^\d{4}-\d{2}-\d{2}$/.test(effDate)) {
      return NextResponse.json({ error: "Valid voucherId UUID and effectiveDate (YYYY-MM-DD) required" }, { status: 400 });
    }
    const [targetVch] = await db
      .select({ id: vouchers.id, posting_date: vouchers.posting_date })
      .from(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .limit(1);
    if (!targetVch) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
    const [ent] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (ent) {
      const ef = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
      if (ef.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) && targetVch.posting_date <= ef.booksLockedUntil) {
        return NextResponse.json({ error: `SAP OB52 Period Lock: Books frozen up to ${ef.booksLockedUntil}.` }, { status: 403 });
      }
    }
    const [y, m] = effDate.split("-");
    const [updated] = await db
      .update(vouchers)
      .set({ effective_date: effDate, gst_portal_period: `${m}${y}` })
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .returning();
    return NextResponse.json({ ok: true, voucher: updated });
  }

  if (body?.action === "set_gst_status") {
    const voucherId = String(body.voucherId || "");
    const nextStatus = String(body.gstReconStatus || "").toUpperCase();
    const allowed = new Set(["RECONCILED", "MISMATCHED", "PERIOD_MISMATCH", "BOOKS_ONLY", "PENDING", "NOT_APPLICABLE"]);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(voucherId) || !allowed.has(nextStatus)) {
      return NextResponse.json({ error: "Valid voucherId and gstReconStatus required" }, { status: 400 });
    }
    const [targetVch] = await db
      .select({ id: vouchers.id, posting_date: vouchers.posting_date })
      .from(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .limit(1);
    if (!targetVch) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
    const [ent] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (ent) {
      const ef = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
      if (ef.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) && targetVch.posting_date <= ef.booksLockedUntil) {
        return NextResponse.json({ error: `SAP OB52 Period Lock: Books frozen up to ${ef.booksLockedUntil}.` }, { status: 403 });
      }
    }
    const [updated] = await db
      .update(vouchers)
      .set({
        gst_recon_status: nextStatus,
        ...(nextStatus === "NOT_APPLICABLE" ? { gst_return_section: "EXCLUDED" } : {}),
        ...(nextStatus === "RECONCILED" ? { gst_uncertain_reason: "" } : {}),
      })
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .returning();
    return NextResponse.json({ ok: true, voucher: updated });
  }

  if (body?.action === "sync_voucher_statuses") {
    const items = Array.isArray(body.updates)
      ? (body.updates as Array<{ voucherId?: string; status?: string }>).slice(0, 2000)
      : [];
    const allowed = new Set(["RECONCILED", "MISMATCHED", "PERIOD_MISMATCH", "BOOKS_ONLY", "PENDING"]);
    let updatedCount = 0;
    const byStatus = new Map<string, string[]>();
    for (const it of items) {
      const vid = String(it.voucherId || "");
      const st = String(it.status || "").toUpperCase();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(vid) || !allowed.has(st)) continue;
      const arr = byStatus.get(st) ?? [];
      arr.push(vid);
      byStatus.set(st, arr);
    }
    for (const [st, ids] of byStatus.entries()) {
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        await db
          .update(vouchers)
          .set({ gst_recon_status: st })
          .where(and(eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId), inArray(vouchers.id, chunk)));
        updatedCount += chunk.length;
      }
    }
    return NextResponse.json({ ok: true, updatedCount });
  }

  if (body?.action === "update_ims_action") {
    const portalRecordId = String(body.portalRecordId || "");
    const imsAction = String(body.imsAction || "ACCEPT").toUpperCase();
    if (imsAction !== "ACCEPT" && imsAction !== "REJECT" && imsAction !== "PENDING") {
      return NextResponse.json({ error: "imsAction must be ACCEPT, REJECT, or PENDING." }, { status: 400 });
    }
    const acceptAndCreateVoucher = Boolean(body.acceptAndCreateVoucher);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(portalRecordId)) {
      return NextResponse.json({ error: "Valid portalRecordId UUID required" }, { status: 400 });
    }
    if (acceptAndCreateVoucher && !access.permissions.canPost && access.role !== "MASTER_ADMIN") {
      return NextResponse.json(
        { error: "RBAC: posting authority required to auto-book IMS portal invoices into books." },
        { status: 403 }
      );
    }

    const [rec] = await db
      .select()
      .from(gstPortalRecords)
      .where(
        and(
          eq(gstPortalRecords.id, portalRecordId),
          eq(gstPortalRecords.tenant_id, tenantId),
          eq(gstPortalRecords.entity_id, entityId)
        )
      )
      .limit(1);
    if (!rec) return NextResponse.json({ error: "Portal record not found for this company" }, { status: 404 });

    let createdVoucherId: string | null = rec.matched_voucher_id;
    let updatedRec: typeof gstPortalRecords.$inferSelect | undefined;
    if (acceptAndCreateVoucher && imsAction === "ACCEPT" && !rec.matched_voucher_id) {
      const [ent] = await db
        .select()
        .from(entities)
        .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
        .limit(1);
      const candidateIso = /^\d{2}[-/]\d{2}[-/]\d{4}$/.test(rec.idt)
        ? `${rec.idt.slice(6, 10)}-${rec.idt.slice(3, 5)}-${rec.idt.slice(0, 2)}`
        : /^\d{4}-\d{2}-\d{2}$/.test(rec.idt)
          ? rec.idt
          : "";
      const isRealIsoDate = (d: string) => {
        const m = d.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!m) return false;
        const y = Number(m[1]), mo = Number(m[2]), day = Number(m[3]);
        const dt = new Date(Date.UTC(y, mo - 1, day));
        return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === day;
      };
      const isoDate = candidateIso && isRealIsoDate(candidateIso)
        ? candidateIso
        : new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
      if (ent) {
        const ef = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
        if (ef.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) && isoDate <= ef.booksLockedUntil) {
          return NextResponse.json(
            {
              error: `SAP OB52 Period Lock: Books for ${ent.name} are frozen up to ${ef.booksLockedUntil}. Cannot auto-book IMS invoice dated ${isoDate}.`,
            },
            { status: 403 }
          );
        }
      }

      const accounts = await db
        .select()
        .from(chartOfAccounts)
        .where(and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, entityId)));
      const purchaseAcc = accounts.find((a) => a.gl_code === "510100") ?? accounts.find((a) => a.account_group === "EXPENSE");
      const gstAcc =
        accounts.find((a) => a.gl_code === "120100" && !isOutputGstLedger(a)) ??
        accounts.find((a) => a.account_group === "ASSET" && isExplicitInputCreditGstLedger(a)) ??
        accounts.find((a) => a.account_group === "ASSET" && /\bgst\b/i.test(a.name) && !isOutputGstLedger(a)) ??
        accounts.find((a) => /\binput\s*(?:gst|igst|cgst|sgst)\b/i.test(a.name) && !isOutputGstLedger(a));
      const apAcc = accounts.find((a) => a.gl_code === "200100") ?? accounts.find((a) => a.account_group === "LIABILITY");

      if (!purchaseAcc || !apAcc) {
        return NextResponse.json(
          { error: "Cannot auto-book portal invoice: missing Purchase or Payables ledger in COA." },
          { status: 400 }
        );
      }

      const txval = Number(Number(rec.txval || 0).toFixed(2));
      const gstTotal = Number(
        (Number(rec.iamt || 0) + Number(rec.camt || 0) + Number(rec.samt || 0) + Number(rec.csamt || 0)).toFixed(2)
      );
      const grandTotal = Number((txval + gstTotal).toFixed(2));
      if (!Number.isFinite(txval) || !Number.isFinite(gstTotal) || txval < 0 || gstTotal < 0 || grandTotal <= 0) {
        return NextResponse.json(
          { error: "Cannot auto-book negative or zero-value portal record as Purchase voucher (book credit/debit note manually)." },
          { status: 400 }
        );
      }

      let alreadyBooked = false;
      await db.transaction(async (tx) => {
        const [vCreated] = await tx
          .insert(vouchers)
          .values({
            tenant_id: tenantId,
            entity_id: entityId,
            voucher_number: `PUR-IMS-${rec.inum.slice(0, 17)}-${portalRecordId.slice(0, 6).toUpperCase()}`,
            voucher_type: "PURCHASE",
            voucher_sub_type: "IMS Accepted Portal Purchase",
            posting_date: isoDate,
            supplier_invoice_no: rec.inum,
            supplier_invoice_date: isoDate,
            party_name: rec.party_name || rec.ctin,
            party_gstin: rec.ctin,
            place_of_supply: rec.pos,
            taxable_amount: txval.toFixed(2),
            gst_amount: gstTotal.toFixed(2),
            igst_amount: Number(rec.iamt || 0).toFixed(2),
            cgst_amount: Number(rec.camt || 0).toFixed(2),
            sgst_amount: Number(rec.samt || 0).toFixed(2),
            cess_amount: Number(rec.csamt || 0).toFixed(2),
            total_amount: grandTotal.toFixed(2),
            gst_recon_status: "RECONCILED",
            gst_portal_period: rec.ret_period,
            status: "POSTED",
            narration: `Auto-booked from ${rec.return_type} Portal / IMS Accept`,
            created_by: user.email ?? user.id,
          })
          .returning({ id: vouchers.id });

        // Atomic claim prevents double-click duplicate POSTED vouchers
        const [claimed] = await tx
          .update(gstPortalRecords)
          .set({
            ims_action: imsAction,
            matched_voucher_id: vCreated.id,
            recon_status: "RECONCILED",
            updated_at: new Date(),
          })
          .where(
            and(
              eq(gstPortalRecords.id, portalRecordId),
              eq(gstPortalRecords.tenant_id, tenantId),
              eq(gstPortalRecords.entity_id, entityId),
              isNull(gstPortalRecords.matched_voucher_id)
            )
          )
          .returning();

        if (!claimed) {
          alreadyBooked = true;
          throw new Error("IMS_ALREADY_BOOKED");
        }

        createdVoucherId = vCreated.id;
        updatedRec = claimed;
        const lines: Array<typeof journalLines.$inferInsert> = [
          {
            voucher_id: vCreated.id,
            tenant_id: tenantId,
            entity_id: entityId,
            account_id: purchaseAcc.id,
            line_no: 1,
            debit: txval.toFixed(2),
            credit: "0.00",
            description: `Purchase against ${rec.inum}`,
          },
        ];
        if (gstTotal > 0 && gstAcc) {
          lines.push({
            voucher_id: vCreated.id,
            tenant_id: tenantId,
            entity_id: entityId,
            account_id: gstAcc.id,
            line_no: 2,
            debit: gstTotal.toFixed(2),
            credit: "0.00",
            description: `Input GST against ${rec.inum}`,
          });
        } else if (gstTotal > 0) {
          lines[0].debit = grandTotal.toFixed(2);
        }
        lines.push({
          voucher_id: vCreated.id,
          tenant_id: tenantId,
          entity_id: entityId,
          account_id: apAcc.id,
          line_no: lines.length + 1,
          debit: "0.00",
          credit: grandTotal.toFixed(2),
          is_party_ledger: true,
          description: `Payable to ${rec.party_name || rec.ctin}`,
        });
        await tx.insert(journalLines).values(lines);
      }).catch((err: unknown) => {
        if (err instanceof Error && err.message === "IMS_ALREADY_BOOKED") return;
        throw err;
      });

      if (alreadyBooked) {
        return NextResponse.json(
          { error: "This portal invoice was already booked concurrently." },
          { status: 409 }
        );
      }
    }

    if (!updatedRec) {
      const [u] = await db
        .update(gstPortalRecords)
        .set({
          ims_action: imsAction,
          matched_voucher_id: createdVoucherId,
          recon_status: createdVoucherId ? "RECONCILED" : rec.recon_status,
          updated_at: new Date(),
        })
        .where(
          and(
            eq(gstPortalRecords.id, portalRecordId),
            eq(gstPortalRecords.tenant_id, tenantId),
            eq(gstPortalRecords.entity_id, entityId)
          )
        )
        .returning();
      updatedRec = u;
    }

    return NextResponse.json({ ok: true, portalRecord: updatedRec, createdVoucherId });
  }

  if (body?.action === "set_gst_reg_date" || body?.action === "refresh_gst_reg_date") {
    if (!access.permissions.canPost && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "RBAC: posting authority required to update GST Registration Date." }, { status: 403 });
    }
    const [ent] = await db
      .select({ id: entities.id, gstin: entities.gstin, feature_flags: entities.feature_flags })
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (!ent) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

    if (body.action === "set_gst_reg_date") {
      const parsedIso = parseGstDateToIso(String(body.gstRegistrationDate || ""));
      if (!parsedIso) {
        return NextResponse.json(
          { error: "Enter a valid GST Registration Date on or after 01-07-2017 (DD-MM-YYYY or YYYY-MM-DD)." },
          { status: 400 }
        );
      }
      await saveEntityGstRegistrationDate(ent.id, parsedIso);
      return NextResponse.json({ ok: true, gstRegistrationDate: parsedIso, source: "MANUAL" });
    }

    const cleanGstin = (ent.gstin || "").trim().toUpperCase();
    if (!/^[0-9A-Z]{15}$/.test(cleanGstin)) {
      return NextResponse.json({ error: "Company does not have a valid 15-character GSTIN configured." }, { status: 400 });
    }
    const { regDateIso, source } = await resolveEntityGstRegistrationDate({
      entityId: ent.id,
      gstin: cleanGstin,
      allowLookup: true,
      forceRefresh: true,
    });
    if (!regDateIso) {
      return NextResponse.json(
        { error: "Could not retrieve GST Registration Date from GSTN API right now. You can enter it manually using Edit." },
        { status: 502 }
      );
    }
    return NextResponse.json({ ok: true, gstRegistrationDate: regDateIso, source });
  }

  return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
}
