import { NextResponse, connection } from "next/server";
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { csvSafeCell } from "@/lib/csv-safe";
import { fuzzyScoreText } from "@/lib/fuzzy-ledger-search";
import {
  classifySameGstinCluster,
  FULL_GSTIN_REGEX,
  type GstinNameVariantInput,
} from "@/lib/same-gstin-matcher";
import {
  computeFifoPurchaseDischarge,
  type FifoBillDischargeRow,
  type FifoLedgerInputEntry,
} from "@/lib/fifo-payment-discharge";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

type RowObj = Record<string, unknown>;

function rowsOf<T = RowObj>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === "object" && "rows" in res && Array.isArray((res as { rows?: unknown }).rows)) {
    return (res as { rows: T[] }).rows;
  }
  return [];
}

function defaultFyDates(): { from: string; to: string } {
  const now = new Date(Date.now() + 330 * 60_000);
  const sy = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  return { from: `${sy}-04-01`, to: `${sy + 1}-03-31` };
}

function todayIstStr(): string {
  const now = new Date(Date.now() + 330 * 60_000);
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function entityInClause(col: SQL, entityIds: string[]): SQL {
  if (entityIds.length === 0) return sql`TRUE`;
  return sql`${col} IN (${sql.join(entityIds.map((id) => sql`${id}::uuid`), sql`, `)})`;
}

const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

function extractPanKey(gstin: string, profilePan: string, fallbackName: string): string {
  const g = String(gstin || "").trim().toUpperCase();
  if (g.length === 15 && PAN_RE.test(g.slice(2, 12))) return `PAN:${g.slice(2, 12)}`;
  const p = String(profilePan || "").trim().toUpperCase();
  if (p.length === 10 && PAN_RE.test(p)) return `PAN:${p}`;
  const n = String(fallbackName || "").trim().toUpperCase();
  return n ? `NAME:${n}` : "";
}

async function computeOverdue180FifoByPan(
  tenantId: string,
  entityIds: string[],
  vchEntCond: SQL,
  today: string
): Promise<{
  overdueBills: Array<FifoBillDischargeRow & { panKey: string }>;
  totalOverdueAmount: number;
  totalItcAtRisk: number;
}> {
  const [profRes, purRes, payRes] = await Promise.all([
    db.execute(sql`
      SELECT
        lower(trim(p.name)) AS lk,
        UPPER(TRIM(COALESCE(p.pan, ''))) AS pan,
        UPPER(TRIM(COALESCE(p.gstin, ''))) AS gstin,
        LOWER(TRIM(COALESCE(p.gst_registration_type, ''))) AS reg_type
      FROM party_profiles p
      WHERE p.tenant_id = ${tenantId}::uuid
        AND COALESCE(TRIM(p.name), '') <> ''
    `),
    db.execute(sql`
      SELECT
        v.id AS voucher_id,
        v.entity_id,
        COALESCE(e.company_code, '') AS company_code,
        COALESCE(e.name, '') AS entity_name,
        v.voucher_number,
        v.posting_date,
        COALESCE(v.supplier_invoice_no, '') AS supplier_invoice_no,
        COALESCE(v.supplier_invoice_date, '') AS supplier_invoice_date,
        COALESCE(v.party_name, '') AS party_name,
        UPPER(TRIM(COALESCE(v.party_gstin, ''))) AS party_gstin,
        LOWER(TRIM(COALESCE(v.gst_registration_type, ''))) AS reg_type,
        COALESCE(v.is_import, false) AS is_import,
        COALESCE(v.is_rcm, false) AS is_rcm,
        COALESCE(v.is_eligible_for_itc, true) AS is_eligible_for_itc,
        COALESCE(v.is_itc_reversed, false) AS is_itc_reversed,
        COALESCE(v.gst_amount::numeric, 0)::float8 AS gst_amount,
        COALESCE(v.cgst_amount::numeric, 0)::float8 AS cgst_amount,
        COALESCE(v.sgst_amount::numeric, 0)::float8 AS sgst_amount,
        COALESCE(v.igst_amount::numeric, 0)::float8 AS igst_amount,
        ABS(COALESCE(v.total_amount::numeric, 0))::float8 AS total_amount
      FROM vouchers v
      LEFT JOIN entities e ON e.id = v.entity_id
      WHERE v.tenant_id = ${tenantId}::uuid
        AND ${vchEntCond}
        AND v.status = 'POSTED'
        AND v.voucher_type = 'PURCHASE'
        AND COALESCE(TRIM(v.party_name), '') <> ''
    `),
    db.execute(sql`
      WITH pur_names AS (
        SELECT DISTINCT lower(trim(v.party_name)) AS lk
        FROM vouchers v
        WHERE v.tenant_id = ${tenantId}::uuid
          AND ${vchEntCond}
          AND v.status = 'POSTED'
          AND v.voucher_type = 'PURCHASE'
          AND COALESCE(TRIM(v.party_name), '') <> ''
        UNION
        SELECT DISTINCT lower(trim(p.name)) AS lk
        FROM party_profiles p
        WHERE p.tenant_id = ${tenantId}::uuid
          AND p.party_type IN ('VENDOR', 'BOTH')
      )
      SELECT
        v.id AS voucher_id,
        v.entity_id,
        v.voucher_number,
        v.voucher_type,
        v.posting_date,
        lower(trim(coa.name)) AS lk,
        MAX(UPPER(TRIM(COALESCE(v.party_gstin, '')))) AS party_gstin,
        COALESCE(SUM(jl.debit::numeric), 0)::float8 AS dr_amt
      FROM journal_lines jl
      JOIN vouchers v ON v.id = jl.voucher_id
      JOIN chart_of_accounts coa ON coa.id = jl.account_id
      JOIN pur_names pn ON pn.lk = lower(trim(coa.name))
      WHERE jl.tenant_id = ${tenantId}::uuid
        AND v.tenant_id = ${tenantId}::uuid
        AND ${vchEntCond}
        AND v.status = 'POSTED'
        AND v.voucher_type IN ('PAYMENT', 'DEBIT_NOTE', 'BANK', 'CASH_PAYMENT', 'JOURNAL', 'CONTRA')
        AND jl.debit::numeric > 0.01
      GROUP BY v.id, v.entity_id, v.voucher_number, v.voucher_type, v.posting_date, lower(trim(coa.name))
    `),
  ]);

  const profMap = new Map<string, { pan: string; gstin: string; isOverseas: boolean }>();
  for (const r of rowsOf(profRes)) {
    const lk = String(r.lk || "");
    if (!lk) continue;
    const gstin = String(r.gstin || "");
    const rawPan = String(r.pan || "");
    const pan = PAN_RE.test(rawPan) ? rawPan : gstin.length === 15 && PAN_RE.test(gstin.slice(2, 12)) ? gstin.slice(2, 12) : "";
    const isOverseas = String(r.reg_type || "") === "overseas";
    const prev = profMap.get(lk);
    if (!prev || (!prev.pan && pan)) {
      profMap.set(lk, { pan, gstin: prev?.gstin || gstin, isOverseas: prev?.isOverseas || isOverseas });
    }
  }

  const buckets = new Map<string, { entries: FifoLedgerInputEntry[]; isOverseas: boolean }>();
  const ensureBucket = (key: string) => {
    let b = buckets.get(key);
    if (!b) {
      b = { entries: [], isOverseas: false };
      buckets.set(key, b);
    }
    return b;
  };

  const activePanKeys = new Set<string>();
  for (const r of rowsOf(purRes)) {
    const partyName = String(r.party_name || "").trim();
    const lk = partyName.toLowerCase();
    const prof = profMap.get(lk);
    const gstin = String(r.party_gstin || "").trim().toUpperCase();
    const key = extractPanKey(gstin || prof?.gstin || "", prof?.pan || "", partyName);
    if (!key) continue;
    activePanKeys.add(key);
    const b = ensureBucket(key);
    const isOv = Boolean(r.is_import) || String(r.reg_type || "") === "overseas" || Boolean(prof?.isOverseas);
    if (isOv && !gstin) b.isOverseas = true;
    const amt = Number(r.total_amount || 0);
    if (amt <= 0.01) continue;
    b.entries.push({
      voucherId: String(r.voucher_id || ""),
      entityId: String(r.entity_id || ""),
      entityName: String(r.entity_name || ""),
      companyCode: String(r.company_code || ""),
      voucherNumber: String(r.voucher_number || ""),
      voucherType: "PURCHASE",
      postingDate: String(r.posting_date || ""),
      supplierInvoiceNo: String(r.supplier_invoice_no || ""),
      supplierInvoiceDate: String(r.supplier_invoice_date || ""),
      partyName,
      partyGstin: gstin,
      debit: 0,
      credit: amt,
      gstAmount: Number(r.gst_amount || 0),
      cgstAmount: Number(r.cgst_amount || 0),
      sgstAmount: Number(r.sgst_amount || 0),
      igstAmount: Number(r.igst_amount || 0),
      isImport: Boolean(r.is_import) || String(r.reg_type || "") === "overseas",
      isRcm: Boolean(r.is_rcm),
      isEligibleForItc: r.is_eligible_for_itc !== false,
      isItcReversed: Boolean(r.is_itc_reversed),
    });
  }

  for (const r of rowsOf(payRes)) {
    const lk = String(r.lk || "");
    const prof = profMap.get(lk);
    const gstin = String(r.party_gstin || "").trim().toUpperCase();
    const key = extractPanKey(gstin || prof?.gstin || "", prof?.pan || "", lk);
    if (!key || !activePanKeys.has(key)) continue;
    const dr = Number(r.dr_amt || 0);
    if (dr <= 0.01) continue;
    ensureBucket(key).entries.push({
      voucherId: String(r.voucher_id || ""),
      entityId: String(r.entity_id || ""),
      voucherNumber: String(r.voucher_number || ""),
      voucherType: String(r.voucher_type || "PAYMENT"),
      postingDate: String(r.posting_date || ""),
      partyName: lk,
      partyGstin: gstin,
      debit: dr,
      credit: 0,
    });
  }

  const overdueBills: Array<FifoBillDischargeRow & { panKey: string }> = [];
  let totalOverdueAmount = 0;
  let totalItcAtRisk = 0;

  for (const [panKey, b] of buckets.entries()) {
    const res = computeFifoPurchaseDischarge(b.entries, {
      asOfDate: today,
      isOverseasParty: b.isOverseas,
    });
    for (const bill of res.overdue180Bills) {
      // Strictly flag domestic GST ITC purchases (exclude foreign imports/RCM/already-reversed)
      if (!bill.isDomesticGstItc) continue;
      overdueBills.push({ ...bill, panKey });
      totalOverdueAmount = Number((totalOverdueAmount + bill.unpaidFifo).toFixed(2));
      totalItcAtRisk = Number((totalItcAtRisk + bill.itcAtRisk).toFixed(2));
    }
  }

  overdueBills.sort((a, b) => b.itcAtRisk - a.itcAtRisk || b.daysOverdue180 - a.daysOverdue180 || b.unpaidFifo - a.unpaidFifo);
  return { overdueBills, totalOverdueAmount, totalItcAtRisk };
}

function xmlEsc(v: unknown): string {
  return String(v ?? "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function excelSafe(v: unknown): string {
  const s = String(v ?? "");
  return s && ["=", "+", "-", "@", "\t", "\r"].includes(s[0]) ? `'${s}` : s;
}

function xlsResponse(
  filename: string,
  sheetName: string,
  title: string,
  subtitle: string,
  headers: string[],
  rows: Array<Array<unknown>>,
  numCols: Set<number> = new Set(),
  footerRow?: Array<unknown>
) {
  const cell = (val: unknown, isNum = false, style = "") => {
    const st = style ? ` ss:StyleID="${style}"` : "";
    if (isNum) {
      const n = Number(val);
      return `<Cell${st}><Data ss:Type="Number">${Number.isFinite(n) ? n.toFixed(2) : "0.00"}</Data></Cell>`;
    }
    return `<Cell${st}><Data ss:Type="String">${xmlEsc(excelSafe(val))}</Data></Cell>`;
  };
  const bodyRows = rows.map(
    (r) => `<Row>${r.map((v, i) => cell(v, numCols.has(i) && v !== "" && v !== null && v !== undefined, numCols.has(i) ? "num" : "")).join("")}</Row>`
  );
  const footXml = footerRow
    ? `<Row>${footerRow.map((v, i) => cell(v, numCols.has(i) && v !== "" && v !== null && v !== undefined, numCols.has(i) ? "totnum" : "tot")).join("")}</Row>`
    : "";
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<?mso-application progid="Excel.Sheet"?>',
    '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">',
    "<Styles>",
    '<Style ss:ID="title"><Font ss:Bold="1" ss:Size="12" ss:Color="#1E3A5F"/></Style>',
    '<Style ss:ID="sub"><Font ss:Italic="1" ss:Size="10" ss:Color="#475569"/></Style>',
    '<Style ss:ID="hdr"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#1E3A5F" ss:Pattern="Solid"/></Style>',
    '<Style ss:ID="num"><NumberFormat ss:Format="#,##0.00"/></Style>',
    '<Style ss:ID="tot"><Font ss:Bold="1"/><Interior ss:Color="#E6F4EA" ss:Pattern="Solid"/></Style>',
    '<Style ss:ID="totnum"><Font ss:Bold="1"/><Interior ss:Color="#E6F4EA" ss:Pattern="Solid"/><NumberFormat ss:Format="#,##0.00"/></Style>',
    "</Styles>",
    `<Worksheet ss:Name="${xmlEsc(sheetName.slice(0, 31))}"><Table>`,
    `<Row>${cell(title, false, "title")}</Row>`,
    `<Row>${cell(subtitle, false, "sub")}</Row>`,
    "<Row></Row>",
    `<Row>${headers.map((h) => cell(h, false, "hdr")).join("")}</Row>`,
    ...bodyRows,
    footXml,
    "</Table></Worksheet></Workbook>",
  ].join("\n");
  return new NextResponse(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.ms-excel; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename.replace(/[^a-zA-Z0-9._-]/g, "_")}"`,
      "Cache-Control": "no-store",
    },
  });
}

function csvResponse(filename: string, headers: string[], rows: Array<Array<unknown>>) {
  const body =
    "\uFEFF" +
    [headers.map(csvSafeCell).join(","), ...rows.map((r) => r.map(csvSafeCell).join(","))].join("\n");
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename.replace(/[^a-zA-Z0-9._-]/g, "_")}"`,
      "Cache-Control": "no-store",
    },
  });
}

function signedOpeningExpr(alias = "a"): SQL {
  const raw = sql.raw(alias);
  return sql`(CASE WHEN UPPER(COALESCE(${raw}.opening_balance_type, 'DR')) = 'CR' THEN -ABS(COALESCE(${raw}.opening_balance::numeric, 0)) ELSE ABS(COALESCE(${raw}.opening_balance::numeric, 0)) END)`;
}

function ledgerGroupFilterSql(groupFilter: string): SQL {
  switch (groupFilter.toUpperCase()) {
    case "ASSETS":
      return sql`UPPER(COALESCE(a.account_group,'')) = 'ASSET'`;
    case "LIABILITIES":
      return sql`UPPER(COALESCE(a.account_group,'')) IN ('LIABILITY','EQUITY')`;
    case "INCOME":
      return sql`UPPER(COALESCE(a.account_group,'')) = 'REVENUE'`;
    case "EXPENSES":
      return sql`UPPER(COALESCE(a.account_group,'')) = 'EXPENSE'`;
    case "CASH_BANK":
      return sql`(COALESCE(a.is_bank_account, false) = true OR a.sub_group ILIKE '%cash%' OR a.parent_group_name ILIKE '%cash%' OR a.sub_group ILIKE '%bank%' OR a.parent_group_name ILIKE '%bank%')`;
    case "SUNDRY_DEBTORS":
      return sql`(a.parent_group_name ILIKE '%debtor%' OR a.sub_group ILIKE '%debtor%' OR a.sub_group ILIKE '%receivable%')`;
    case "SUNDRY_CREDITORS":
      return sql`(a.parent_group_name ILIKE '%creditor%' OR a.sub_group ILIKE '%creditor%' OR a.sub_group ILIKE '%payable%')`;
    case "DUTIES_TAXES":
      return sql`(a.parent_group_name ILIKE '%duties%' OR a.parent_group_name ILIKE '%tax%' OR a.sub_group ILIKE '%gst%' OR a.sub_group ILIKE '%tds%' OR a.sub_group ILIKE '%duties%')`;
    default:
      return sql`TRUE`;
  }
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = (url.searchParams.get("tenantId") || "").trim();
  if (!tenantId || !UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await ensureErpSchemaReady();

  const entityIdsParam = (url.searchParams.get("entityIds") || url.searchParams.get("entityId") || "").trim();
  const rawEntityIds =
    entityIdsParam && entityIdsParam.toUpperCase() !== "ALL"
      ? entityIdsParam
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s && s.toUpperCase() !== "ALL" && UUID_RE.test(s))
      : [];
  const branchEntityId = access.permissions.entityId;
  if (branchEntityId && rawEntityIds.some((id) => id !== branchEntityId)) {
    return NextResponse.json({ error: "Forbidden for requested branch/entity." }, { status: 403 });
  }
  const entityIds = branchEntityId ? [branchEntityId] : rawEntityIds;

  const mode = (url.searchParams.get("mode") || "home").trim().toLowerCase();
  const fy = defaultFyDates();
  const fromParam = (url.searchParams.get("from") || "").trim();
  const toParam = (url.searchParams.get("to") || "").trim();
  const from = DATE_RE.test(fromParam) ? fromParam : fy.from;
  const to = DATE_RE.test(toParam) ? toParam : fy.to;
  const search = (url.searchParams.get("search") || "").trim();
  const includeOptional = url.searchParams.get("includeOptional") === "true";
  const page = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);
  const rawPageSize = Number(url.searchParams.get("pageSize") || "50") || 50;
  const maxPageSize = mode === "ledger_statement" ? 250000 : 100000;
  const pageSize = Math.min(maxPageSize, Math.max(10, rawPageSize));
  const offset = (page - 1) * pageSize;
  const exportCsv = url.searchParams.get("exportCsv") === "true";
  const exportXls = url.searchParams.get("exportXls") === "true";
  const isExport = exportCsv || exportXls;
  const allDates = url.searchParams.get("allDates") === "true";
  const today = todayIstStr();

  const statusCond = includeOptional
    ? sql`v.status IN ('POSTED', 'OPTIONAL')`
    : sql`v.status = 'POSTED'`;
  const vchEntCond = entityInClause(sql`v.entity_id`, entityIds);
  const coaEntCond = entityInClause(sql`a.entity_id`, entityIds);
  const itemEntCond = entityInClause(sql`i.entity_id`, entityIds);

  try {
    // ── 1. REPORTING HOME (4 parallel fast aggregates, ~350ms) ──
    if (mode === "home") {
      const [ledRes, stkRes, vchExcRes, negLedRes] = await Promise.all([
        db.execute(sql`
          SELECT
            COUNT(*)::int AS total_ledgers,
            COUNT(*) FILTER (WHERE COALESCE(a.is_bank_account, false) = true OR a.sub_group ILIKE '%cash%' OR a.parent_group_name ILIKE '%cash%' OR a.sub_group ILIKE '%bank%' OR a.parent_group_name ILIKE '%bank%')::int AS cash_bank_count
          FROM chart_of_accounts a
          WHERE a.tenant_id = ${tenantId}::uuid AND ${coaEntCond}
        `),
        db.execute(sql`
          SELECT
            COUNT(*)::int AS total_items,
            COUNT(*) FILTER (WHERE i.qty_on_hand::numeric > 0)::int AS in_stock_items,
            COUNT(*) FILTER (WHERE i.qty_on_hand::numeric < 0)::int AS negative_items,
            COUNT(*) FILTER (WHERE i.qty_on_hand::numeric = 0)::int AS zero_items,
            COALESCE(SUM(i.qty_on_hand::numeric * i.avg_cost::numeric), 0)::numeric AS avg_valuation
          FROM inventory_items i
          WHERE i.tenant_id = ${tenantId}::uuid AND ${itemEntCond}
        `),
        db.execute(sql`
          SELECT
            COUNT(*)::int AS total_all_time,
            COUNT(*) FILTER (WHERE ${statusCond} AND v.posting_date >= ${from} AND v.posting_date <= ${to})::int AS posted_in_period,
            COUNT(*) FILTER (WHERE v.status = 'OPTIONAL')::int AS optional_cnt,
            COUNT(*) FILTER (WHERE v.status = 'CANCELLED')::int AS cancelled_cnt,
            COUNT(*) FILTER (WHERE v.status = 'DRAFT')::int AS draft_cnt,
            COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.posting_date > ${today})::int AS post_dated_cnt,
            COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.voucher_type IN ('SALES','PURCHASE') AND ABS(COALESCE(v.total_amount::numeric,0)) >= 50000 AND COALESCE(v.eway_bill_no,'') = '')::int AS missing_eway_cnt,
            COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.voucher_type IN ('SALES','PURCHASE') AND COALESCE(v.gst_amount::numeric,0) > 0 AND COALESCE(v.party_gstin,'') = '')::int AS missing_gstin_cnt,
            COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.voucher_type = 'PURCHASE' AND COALESCE(v.supplier_invoice_no,'') = '')::int AS missing_supp_inv_cnt,
            COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.gst_recon_status = 'UNCERTAIN')::int AS uncertain_gst_cnt,
            COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.voucher_type NOT IN ('SALES','PAYMENT','RECEIPT','CONTRA','BANK','STOCK_JOURNAL','PHYSICAL_STOCK') AND NOT EXISTS (SELECT 1 FROM voucher_attachments va WHERE va.voucher_id = v.id AND va.tenant_id = ${tenantId}::uuid))::int AS doc_not_linked_cnt
          FROM vouchers v
          WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond}
        `),
        db.execute(sql`
          WITH bal AS (
            SELECT a.id,
                   ${signedOpeningExpr("a")} + COALESCE(SUM(CASE WHEN v.id IS NOT NULL THEN jl.debit::numeric - jl.credit::numeric ELSE 0 END), 0)::numeric AS net_dr
            FROM chart_of_accounts a
            LEFT JOIN journal_lines jl ON jl.account_id = a.id AND jl.tenant_id = ${tenantId}::uuid
            LEFT JOIN vouchers v ON v.id = jl.voucher_id AND v.tenant_id = ${tenantId}::uuid AND v.status = 'POSTED' AND v.posting_date <= ${to}
            WHERE a.tenant_id = ${tenantId}::uuid AND ${coaEntCond}
              AND (COALESCE(a.is_bank_account, false) = true OR a.sub_group ILIKE '%cash%' OR a.parent_group_name ILIKE '%cash%' OR a.sub_group ILIKE '%bank%' OR a.parent_group_name ILIKE '%bank%')
            GROUP BY a.id
          )
          SELECT COUNT(*)::int AS neg_cash_bank_cnt FROM bal WHERE net_dr < -0.01
        `),
      ]);

      const led = rowsOf(ledRes)[0] ?? {};
      const stk = rowsOf(stkRes)[0] ?? {};
      const vx = rowsOf(vchExcRes)[0] ?? {};
      const nl = rowsOf(negLedRes)[0] ?? {};

      const exceptions = {
        negativeStock: Number(stk.negative_items || 0),
        negativeLedgers: Number(nl.neg_cash_bank_cnt || 0),
        missingEway: Number(vx.missing_eway_cnt || 0),
        missingGstin: Number(vx.missing_gstin_cnt || 0),
        missingSupplierInv: Number(vx.missing_supp_inv_cnt || 0),
        uncertainGst: Number(vx.uncertain_gst_cnt || 0),
        docNotLinked: Number(vx.doc_not_linked_cnt || 0),
        optional: Number(vx.optional_cnt || 0),
        cancelled: Number(vx.cancelled_cnt || 0),
        postDated: Number(vx.post_dated_cnt || 0),
        draft: Number(vx.draft_cnt || 0),
      };
      const totalExceptions = Object.values(exceptions).reduce((a, b) => a + b, 0);

      return NextResponse.json({
        ok: true,
        mode: "home",
        period: { from, to },
        ledgers: {
          totalCount: Number(led.total_ledgers || 0),
          cashBankCount: Number(led.cash_bank_count || 0),
          negCashBankCount: Number(nl.neg_cash_bank_cnt || 0),
        },
        stock: {
          totalItems: Number(stk.total_items || 0),
          inStockItems: Number(stk.in_stock_items || 0),
          negativeItems: Number(stk.negative_items || 0),
          zeroItems: Number(stk.zero_items || 0),
          avgValuation: Number(stk.avg_valuation || 0),
        },
        vouchers: {
          totalAllTime: Number(vx.total_all_time || 0),
          postedInPeriod: Number(vx.posted_in_period || 0),
        },
        exceptions: {
          ...exceptions,
          totalAlerts: totalExceptions,
        },
      });
    }

    // ── 2. ALL LEDGERS (Fast SQL paginated + Same-GSTIN Unified Rule + Fuzzy Name/GSTIN Search) ──
    if (mode === "all_ledgers") {
      const groupFilter = (url.searchParams.get("groupFilter") || "ALL").trim();
      const parentGroup = (url.searchParams.get("parentGroup") || "").trim();
      const nonZeroOnly = url.searchParams.get("nonZeroOnly") === "true";
      const groupByGstin = url.searchParams.get("groupByGstin") !== "false";
      const sort = (url.searchParams.get("sort") || "name_asc").trim().toLowerCase();

      const grpCond = ledgerGroupFilterSql(groupFilter);
      const pgCond = parentGroup && parentGroup !== "ALL"
        ? sql`COALESCE(NULLIF(a.parent_group_name,''), a.sub_group, a.account_group) = ${parentGroup}`
        : sql`TRUE`;

      // Compute full scoped FY balances + deduplicated GSTIN per ledger in SQL (~450ms)
      const [listRes, grpRes, ownGstRes] = await Promise.all([
        db.execute(sql`
          WITH party_gst AS (
            SELECT
              p.entity_id,
              LOWER(TRIM(p.name)) AS name_key,
              MAX(CASE WHEN LENGTH(TRIM(COALESCE(p.gstin,''))) = 15 THEN UPPER(TRIM(p.gstin)) ELSE '' END) AS gstin
            FROM party_profiles p
            WHERE p.tenant_id = ${tenantId}::uuid
            GROUP BY p.entity_id, LOWER(TRIM(p.name))
          ),
          party_gst_global AS (
            SELECT
              LOWER(TRIM(p.name)) AS name_key,
              MAX(CASE WHEN LENGTH(TRIM(COALESCE(p.gstin,''))) = 15 THEN UPPER(TRIM(p.gstin)) ELSE '' END) AS gstin
            FROM party_profiles p
            WHERE p.tenant_id = ${tenantId}::uuid AND p.entity_id IS NULL
            GROUP BY LOWER(TRIM(p.name))
          ),
          agg AS (
            SELECT
              jl.account_id,
              COALESCE(SUM(CASE WHEN v.posting_date < ${from} THEN jl.debit::numeric - jl.credit::numeric ELSE 0 END), 0)::numeric AS prior_net,
              COALESCE(SUM(CASE WHEN v.posting_date >= ${from} AND v.posting_date <= ${to} THEN jl.debit::numeric ELSE 0 END), 0)::numeric AS p_dr,
              COALESCE(SUM(CASE WHEN v.posting_date >= ${from} AND v.posting_date <= ${to} THEN jl.credit::numeric ELSE 0 END), 0)::numeric AS p_cr,
              COUNT(DISTINCT CASE WHEN v.posting_date >= ${from} AND v.posting_date <= ${to} THEN v.id END)::int AS v_cnt,
              COUNT(DISTINCT v.id)::int AS all_v_cnt,
              COALESCE(MAX(v.posting_date), '') AS last_txn_date
            FROM journal_lines jl
            JOIN vouchers v ON v.id = jl.voucher_id
            WHERE jl.tenant_id = ${tenantId}::uuid
              AND v.tenant_id = ${tenantId}::uuid
              AND ${statusCond}
              AND ${vchEntCond}
              AND v.posting_date <= ${to}
            GROUP BY jl.account_id
          )
          SELECT
            a.id,
            a.gl_code,
            a.name,
            a.account_group,
            a.sub_group,
            COALESCE(NULLIF(a.parent_group_name,''), a.sub_group, a.account_group) AS parent_group_name,
            COALESCE(a.is_bank_account, false) AS is_bank_account,
            a.entity_id,
            e.company_code AS entity_code,
            e.name AS entity_name,
            COALESCE(e.entity_role, 'STANDALONE') AS entity_role,
            COALESCE(pe.name, '') AS parent_entity_name,
            COALESCE(NULLIF(pg.gstin,''), NULLIF(pgg.gstin,''), '') AS gstin,
            (${signedOpeningExpr("a")} + COALESCE(agg.prior_net, 0))::numeric AS opening_net,
            COALESCE(agg.p_dr, 0)::numeric AS p_dr,
            COALESCE(agg.p_cr, 0)::numeric AS p_cr,
            (${signedOpeningExpr("a")} + COALESCE(agg.prior_net, 0) + COALESCE(agg.p_dr, 0) - COALESCE(agg.p_cr, 0))::numeric AS closing_net,
            COALESCE(agg.v_cnt, 0)::int AS v_cnt,
            COALESCE(agg.all_v_cnt, 0)::int AS all_v_cnt,
            COALESCE(agg.last_txn_date, '') AS last_txn_date
          FROM chart_of_accounts a
          LEFT JOIN entities e ON e.id = a.entity_id
          LEFT JOIN entities pe ON pe.id = e.parent_entity_id
          LEFT JOIN party_gst pg ON pg.entity_id = a.entity_id AND pg.name_key = LOWER(TRIM(a.name))
          LEFT JOIN party_gst_global pgg ON pgg.name_key = LOWER(TRIM(a.name))
          LEFT JOIN agg ON agg.account_id = a.id
          WHERE a.tenant_id = ${tenantId}::uuid
            AND ${coaEntCond}
            AND ${grpCond}
            AND ${pgCond}
          ORDER BY a.name ASC
        `),
        isExport
          ? Promise.resolve([])
          : db.execute(sql`
              SELECT COALESCE(NULLIF(a.parent_group_name,''), a.sub_group, a.account_group) AS grp,
                     COUNT(*)::int AS cnt
              FROM chart_of_accounts a
              WHERE a.tenant_id = ${tenantId}::uuid AND ${coaEntCond}
              GROUP BY 1
              ORDER BY cnt DESC, grp ASC
              LIMIT 40
            `),
        db.execute(sql`
          SELECT UPPER(TRIM(COALESCE(gstin,''))) AS gstin
          FROM entities
          WHERE tenant_id = ${tenantId}::uuid AND LENGTH(TRIM(COALESCE(gstin,''))) = 15
        `),
      ]);

      const ownCompanyGstins = new Set(
        rowsOf(ownGstRes)
          .map((r) => String(r.gstin || "").trim().toUpperCase())
          .filter((g) => g.length === 15)
      );

      interface RawLedgerRow {
        id: string;
        glCode: string;
        name: string;
        accountGroup: string;
        subGroup: string;
        parentGroupName: string;
        isBankAccount: boolean;
        entityId: string;
        entityCode: string;
        entityName: string;
        entityRole: string;
        parentEntityName: string;
        gstin: string;
        openingNet: number;
        periodDr: number;
        periodCr: number;
        closingNet: number;
        voucherCount: number;
        allTimeVoucherCount: number;
        lastTxnDate: string;
      }

      const rawItems: RawLedgerRow[] = rowsOf(listRes).map((r) => ({
        id: String(r.id),
        glCode: String(r.gl_code || ""),
        name: String(r.name || ""),
        accountGroup: String(r.account_group || ""),
        subGroup: String(r.sub_group || ""),
        parentGroupName: String(r.parent_group_name || ""),
        isBankAccount: Boolean(r.is_bank_account),
        entityId: String(r.entity_id || ""),
        entityCode: String(r.entity_code || ""),
        entityName: String(r.entity_name || ""),
        entityRole: String(r.entity_role || "STANDALONE"),
        parentEntityName: String(r.parent_entity_name || ""),
        gstin: String(r.gstin || "").trim().toUpperCase(),
        openingNet: Number(r.opening_net || 0),
        periodDr: Number(r.p_dr || 0),
        periodCr: Number(r.p_cr || 0),
        closingNet: Number(r.closing_net || 0),
        voucherCount: Number(r.v_cnt || 0),
        allTimeVoucherCount: Number(r.all_v_cnt || 0),
        lastTxnDate: String(r.last_txn_date || ""),
      }));

      interface UnifiedLedgerRow {
        id: string;
        glCode: string;
        name: string;
        accountGroup: string;
        subGroup: string;
        parentGroupName: string;
        isBankAccount: boolean;
        entityId: string;
        entityCode: string;
        entityName: string;
        entityRole: string;
        parentEntityName: string;
        entityCodes: string[];
        gstin: string;
        gstinProtectedCollision: boolean;
        gstinCollisionLabel: string;
        isUnifiedGstin: boolean;
        mergedCount: number;
        aliasNames: string[];
        members: Array<{
          id: string;
          name: string;
          entityCode: string;
          entityName: string;
          parentGroupName: string;
          openingNet: number;
          periodDr: number;
          periodCr: number;
          closingNet: number;
          voucherCount: number;
        }>;
        openingNet: number;
        openingDr: number;
        openingCr: number;
        periodDr: number;
        periodCr: number;
        closingNet: number;
        closingDr: number;
        closingCr: number;
        voucherCount: number;
        allTimeVoucherCount: number;
        lastTxnDate: string;
      }

      const toSingle = (r: RawLedgerRow, protectedCollision = false, collisionLabel = ""): UnifiedLedgerRow => ({
        id: r.id,
        glCode: r.glCode,
        name: r.name,
        accountGroup: r.accountGroup,
        subGroup: r.subGroup,
        parentGroupName: r.parentGroupName,
        isBankAccount: r.isBankAccount,
        entityId: r.entityId,
        entityCode: r.entityCode,
        entityName: r.entityName,
        entityRole: r.entityRole,
        parentEntityName: r.parentEntityName,
        entityCodes: r.entityCode ? [r.entityCode] : [],
        gstin: r.gstin,
        gstinProtectedCollision: protectedCollision,
        gstinCollisionLabel: collisionLabel,
        isUnifiedGstin: false,
        mergedCount: 1,
        aliasNames: [],
        members: [
          {
            id: r.id,
            name: r.name,
            entityCode: r.entityCode,
            entityName: r.entityName,
            parentGroupName: r.parentGroupName,
            openingNet: r.openingNet,
            periodDr: r.periodDr,
            periodCr: r.periodCr,
            closingNet: r.closingNet,
            voucherCount: r.voucherCount,
          },
        ],
        openingNet: r.openingNet,
        openingDr: r.openingNet > 0 ? r.openingNet : 0,
        openingCr: r.openingNet < 0 ? Math.abs(r.openingNet) : 0,
        periodDr: r.periodDr,
        periodCr: r.periodCr,
        closingNet: r.closingNet,
        closingDr: r.closingNet > 0 ? r.closingNet : 0,
        closingCr: r.closingNet < 0 ? Math.abs(r.closingNet) : 0,
        voucherCount: r.voucherCount,
        allTimeVoucherCount: r.allTimeVoucherCount,
        lastTxnDate: r.lastTxnDate,
      });

      let unifiedRows: UnifiedLedgerRow[] = [];
      let unifiedGroupCount = 0;
      let protectedCollisionCount = 0;

      if (!groupByGstin) {
        unifiedRows = rawItems.map((r) => toSingle(r));
      } else {
        // STRICT LEGAL-ENTITY ISOLATION: Never merge ledgers across different subsidiary companies (entity_id)!
        // Group duplicate ledgers by (entity_id, GSTIN) strictly WITHIN the same company for statutory compliance.
        const byEntityGstin = new Map<string, { entityId: string; gstin: string; rows: RawLedgerRow[] }>();
        const noGstin: RawLedgerRow[] = [];
        for (const r of rawItems) {
          if (FULL_GSTIN_REGEX.test(r.gstin) && r.entityId) {
            const key = `${r.entityId}::${r.gstin}`;
            const bucket = byEntityGstin.get(key) ?? { entityId: r.entityId, gstin: r.gstin, rows: [] };
            bucket.rows.push(r);
            byEntityGstin.set(key, bucket);
          } else {
            noGstin.push(r);
          }
        }
        for (const r of noGstin) unifiedRows.push(toSingle(r));
        for (const { entityId: scopedEntId, gstin, rows: list } of byEntityGstin.values()) {
          if (list.length === 1) {
            unifiedRows.push(toSingle(list[0]));
            continue;
          }
          // Safety guard: never merge own-company GSTINs, bank GSTINs (ICICI/Axis), or unrelated vendors
          const variantMap = new Map<string, GstinNameVariantInput>();
          for (const item of list) {
            const key = item.name.trim();
            const cur = variantMap.get(key) ?? {
              name: key,
              voucherCount: 0,
              profileCount: 0,
              entityIds: [],
              entityCodes: [],
            };
            cur.voucherCount += item.voucherCount;
            cur.profileCount += 1;
            if (item.entityId && !cur.entityIds.includes(item.entityId)) cur.entityIds.push(item.entityId);
            if (item.entityCode && !cur.entityCodes.includes(item.entityCode)) cur.entityCodes.push(item.entityCode);
            variantMap.set(key, cur);
          }
          const cluster = classifySameGstinCluster({
            gstin,
            variants: Array.from(variantMap.values()),
            ownEntityGstins: ownCompanyGstins,
          });
          if (cluster.status === "COLLISION") {
            protectedCollisionCount += 1;
            for (const item of list) unifiedRows.push(toSingle(item, true, cluster.collisionLabel));
            continue;
          }
          // Safe or Already Uniform -> Unify same-(company, GSTIN) duplicate ledgers into 1 row strictly inside this company
          unifiedGroupCount += 1;
          const openingNet = list.reduce((s, x) => s + x.openingNet, 0);
          const periodDr = list.reduce((s, x) => s + x.periodDr, 0);
          const periodCr = list.reduce((s, x) => s + x.periodCr, 0);
          const closingNet = list.reduce((s, x) => s + x.closingNet, 0);
          const voucherCount = list.reduce((s, x) => s + x.voucherCount, 0);
          const canonical = cluster.suggestedCanonicalName || list[0].name;
          const aliases = Array.from(new Set(list.map((x) => x.name))).filter(
            (n) => n.trim().toLowerCase() !== canonical.trim().toLowerCase()
          );
          const primary = list.reduce((best, x) => (x.voucherCount > best.voucherCount ? x : best), list[0]);
          const singleCode = primary.entityCode || "";
          unifiedRows.push({
            id: `gstin::${scopedEntId}::${gstin}`,
            glCode: primary.glCode,
            name: canonical,
            accountGroup: primary.accountGroup,
            subGroup: primary.subGroup,
            parentGroupName: primary.parentGroupName,
            isBankAccount: list.some((x) => x.isBankAccount),
            entityId: scopedEntId,
            entityCode: singleCode,
            entityName: primary.entityName,
            entityRole: primary.entityRole,
            parentEntityName: primary.parentEntityName,
            entityCodes: singleCode ? [singleCode] : [],
            gstin,
            gstinProtectedCollision: false,
            gstinCollisionLabel: "",
            isUnifiedGstin: true,
            mergedCount: list.length,
            aliasNames: aliases,
            members: list.map((x) => ({
              id: x.id,
              name: x.name,
              entityCode: x.entityCode,
              entityName: x.entityName,
              parentGroupName: x.parentGroupName,
              openingNet: x.openingNet,
              periodDr: x.periodDr,
              periodCr: x.periodCr,
              closingNet: x.closingNet,
              voucherCount: x.voucherCount,
            })),
            openingNet,
            openingDr: openingNet > 0 ? openingNet : 0,
            openingCr: openingNet < 0 ? Math.abs(openingNet) : 0,
            periodDr,
            periodCr,
            closingNet,
            closingDr: closingNet > 0 ? closingNet : 0,
            closingCr: closingNet < 0 ? Math.abs(closingNet) : 0,
            voucherCount,
            allTimeVoucherCount: list.reduce((s, x) => s + x.allTimeVoucherCount, 0),
            lastTxnDate: list.reduce((mx, x) => (x.lastTxnDate > mx ? x.lastTxnDate : mx), ""),
          });
        }
      }

      // Filter non-zero (after GSTIN unification so offsetting inter-company ledgers compute accurately)
      let filtered = nonZeroOnly
        ? unifiedRows.filter(
            (b) =>
              Math.abs(b.openingNet) > 0.005 ||
              Math.abs(b.periodDr) > 0.005 ||
              Math.abs(b.periodCr) > 0.005 ||
              Math.abs(b.closingNet) > 0.005
          )
        : unifiedRows;

      // Fuzzy match by Ledger Name, Alias Names, GSTIN, GL Code, and Group!
      let fuzzyRankMap = new Map<string, number>();
      if (search) {
        const scored = filtered
          .map((row) => ({
            row,
            score: fuzzyScoreText(
              search,
              `${row.name} ${row.aliasNames.join(" ")}`,
              `${row.gstin} ${row.glCode} ${row.parentGroupName} ${row.entityCodes.join(" ")}`
            ),
          }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score || a.row.name.localeCompare(b.row.name));
        fuzzyRankMap = new Map(scored.map((x, idx) => [x.row.id, idx]));
        filtered = scored.map((x) => x.row);
      }

      // Sort
      if (search && fuzzyRankMap.size > 0 && sort === "name_asc") {
        filtered.sort((a, b) => (fuzzyRankMap.get(a.id) ?? 999999) - (fuzzyRankMap.get(b.id) ?? 999999));
      } else if (sort === "name_desc") {
        filtered.sort((a, b) => b.name.localeCompare(a.name));
      } else if (sort === "closing_desc") {
        filtered.sort((a, b) => Math.abs(b.closingNet) - Math.abs(a.closingNet) || a.name.localeCompare(b.name));
      } else if (sort === "dr_desc") {
        filtered.sort((a, b) => b.periodDr - a.periodDr || a.name.localeCompare(b.name));
      } else if (sort === "cr_desc") {
        filtered.sort((a, b) => b.periodCr - a.periodCr || a.name.localeCompare(b.name));
      } else {
        filtered.sort((a, b) => a.name.localeCompare(b.name));
      }

      const totalMatched = filtered.length;
      const totalPeriodDr = filtered.reduce((s, b) => s + b.periodDr, 0);
      const totalPeriodCr = filtered.reduce((s, b) => s + b.periodCr, 0);
      const totalClosingDr = filtered.reduce((s, b) => s + (b.closingNet > 0 ? b.closingNet : 0), 0);
      const totalClosingCr = filtered.reduce((s, b) => s + (b.closingNet < 0 ? -b.closingNet : 0), 0);
      const items = isExport ? filtered.slice(0, 50000) : filtered.slice(offset, offset + pageSize);

      if (exportXls) {
        return xlsResponse(
          `All_Ledgers_${groupByGstin ? "SameGSTIN_" : ""}${from}_to_${to}.xls`,
          "All Ledgers",
          `All Ledgers Directory (${items.length} Ledgers)`,
          `Period: ${from} to ${to} | Mode: ${groupByGstin ? "Same-GSTIN Unified" : "Individual Ledgers"}`,
          ["Ledger Name", "Company Name", "Company Code", "Group Name", "GSTIN", "Aliases", "Opening Balance (Dr)", "Opening Balance (Cr)", "Transaction Dr", "Transaction Cr", "Closing Dr", "Closing Cr", "Vouchers"],
          items.map((x) => [
            x.name,
            x.entityName || x.entityCode,
            x.entityCodes.join(" / "),
            x.parentGroupName,
            x.gstin,
            x.aliasNames.join(" | "),
            Number(x.openingDr.toFixed(2)),
            Number(x.openingCr.toFixed(2)),
            Number(x.periodDr.toFixed(2)),
            Number(x.periodCr.toFixed(2)),
            Number(x.closingDr.toFixed(2)),
            Number(x.closingCr.toFixed(2)),
            x.voucherCount,
          ]),
          new Set([6, 7, 8, 9, 10, 11]),
          ["TOTAL", `${items.length} Ledgers`, "", "", "", "", Number(items.reduce((s, x) => s + x.openingDr, 0).toFixed(2)), Number(items.reduce((s, x) => s + x.openingCr, 0).toFixed(2)), Number(totalPeriodDr.toFixed(2)), Number(totalPeriodCr.toFixed(2)), Number(totalClosingDr.toFixed(2)), Number(totalClosingCr.toFixed(2)), items.reduce((s, x) => s + x.voucherCount, 0)]
        );
      }

      if (exportCsv) {
        return csvResponse(
          `All_Ledgers_${groupByGstin ? "SameGSTIN_" : ""}${from}_to_${to}.csv`,
          ["Ledger Name", "Company Name", "Company Code", "Group Name", "GSTIN", "Aliases", "Opening Dr", "Opening Cr", "Transaction Dr", "Transaction Cr", "Closing Dr", "Closing Cr", "Vouchers"],
          items.map((x) => [
            x.name,
            x.entityName || x.entityCode,
            x.entityCodes.join(" / "),
            x.parentGroupName,
            x.gstin,
            x.aliasNames.join(" | "),
            x.openingDr.toFixed(2),
            x.openingCr.toFixed(2),
            x.periodDr.toFixed(2),
            x.periodCr.toFixed(2),
            x.closingDr.toFixed(2),
            x.closingCr.toFixed(2),
            x.voucherCount,
          ])
        );
      }

      return NextResponse.json({
        ok: true,
        mode: "all_ledgers",
        groupByGstin,
        period: { from, to },
        page,
        pageSize,
        totalCount: totalMatched,
        summary: {
          matchedCount: totalMatched,
          rawLedgerCount: rawItems.length,
          unifiedGstinGroups: unifiedGroupCount,
          protectedCollisionCount,
          totalPeriodDr,
          totalPeriodCr,
          totalClosingDr,
          totalClosingCr,
        },
        groups: rowsOf(grpRes).map((g) => ({ name: String(g.grp || "Unassigned"), count: Number(g.cnt || 0) })),
        rows: items,
      });
    }

    // ── 2b. ULTRA-FAST F4 LEDGER PICKER (Fuzzy Name + GSTIN + Group, ~120ms) ──
    if (mode === "ledger_picker") {
      const metaRes = await db.execute(sql`
        WITH party_gst AS (
          SELECT
            p.entity_id,
            LOWER(TRIM(p.name)) AS name_key,
            MAX(CASE WHEN LENGTH(TRIM(COALESCE(p.gstin,''))) = 15 THEN UPPER(TRIM(p.gstin)) ELSE '' END) AS gstin
          FROM party_profiles p
          WHERE p.tenant_id = ${tenantId}::uuid
          GROUP BY p.entity_id, LOWER(TRIM(p.name))
        )
        SELECT
          a.id,
          a.name,
          a.gl_code,
          COALESCE(NULLIF(a.parent_group_name,''), a.sub_group, a.account_group) AS grp,
          e.company_code AS entity_code,
          COALESCE(pg.gstin, '') AS gstin
        FROM chart_of_accounts a
        LEFT JOIN entities e ON e.id = a.entity_id
        LEFT JOIN party_gst pg ON pg.entity_id = a.entity_id AND pg.name_key = LOWER(TRIM(a.name))
        WHERE a.tenant_id = ${tenantId}::uuid AND ${coaEntCond}
        ORDER BY a.name ASC
      `);
      const allMeta = rowsOf(metaRes).map((r) => ({
        id: String(r.id),
        name: String(r.name || ""),
        glCode: String(r.gl_code || ""),
        groupName: String(r.grp || ""),
        entityCode: String(r.entity_code || ""),
        gstin: String(r.gstin || ""),
      }));
      const matched = search
        ? allMeta
            .map((m) => ({
              m,
              s: fuzzyScoreText(search, m.name, `${m.gstin} ${m.glCode} ${m.groupName} ${m.entityCode}`),
            }))
            .filter((x) => x.s > 0)
            .sort((a, b) => b.s - a.s || a.m.name.localeCompare(b.m.name))
            .map((x) => x.m)
        : allMeta;
      return NextResponse.json({
        ok: true,
        mode: "ledger_picker",
        totalCount: matched.length,
        rows: matched.slice(0, 80),
      });
    }

    // ── 3. FAST SINGLE OR COMBINED-GSTIN LEDGER STATEMENT (paginated SQL + Month-Wise + Voucher Type + Multi-Currency + Search + F1 Detailed) ──
    if (mode === "ledger_statement") {
      const ledgerIdParam = (url.searchParams.get("ledgerId") || "").trim();
      const ledgerIdsParam = (url.searchParams.get("ledgerIds") || "").trim();
      const detailed = url.searchParams.get("detailed") === "true";
      const vTypeFilter = (url.searchParams.get("voucherType") || "ALL").trim().toUpperCase();
      const fxOnly = url.searchParams.get("fxOnly") === "true";
      const rawCur = (url.searchParams.get("currency") || "ALL").trim().toUpperCase();
      const currencyFilter = /^[A-Z]{3}$/.test(rawCur) ? rawCur : "ALL";
      const rawCurMode = (url.searchParams.get("currencyMode") || "INR").trim().toUpperCase();
      const currencyMode: "INR" | "FOREX" | "BOTH" =
        rawCurMode === "FOREX" || rawCurMode === "BOTH" ? rawCurMode : "INR";
      const rawGstin = (url.searchParams.get("gstin") || "ALL").trim().toUpperCase();
      const gstinFilter =
        rawGstin === "UNREG"
          ? "UNREG"
          : FULL_GSTIN_REGEX.test(rawGstin)
            ? rawGstin
            : "ALL";
      const stmtSearch = (url.searchParams.get("search") || "").trim();
      const requestedIds = Array.from(
        new Set(
          (ledgerIdsParam ? ledgerIdsParam.split(",") : [ledgerIdParam])
            .map((s) => s.trim())
            .filter((s) => UUID_RE.test(s))
        )
      ).slice(0, 50);
      if (requestedIds.length === 0) {
        return NextResponse.json({ error: "Valid ledgerId or ledgerIds UUID required" }, { status: 400 });
      }
      const isCombined = requestedIds.length > 1;
      const accIdInSql = sql`IN (${sql.join(requestedIds.map((id) => sql`${id}::uuid`), sql`, `)})`;
      const effCurExpr = sql`UPPER(COALESCE(NULLIF(NULLIF(TRIM(jl.currency_code),''),'INR'), NULLIF(TRIM(v.currency_code),''), 'INR'))`;
      const effRateExpr = sql`(CASE
        WHEN COALESCE(jl.exchange_rate::numeric, 1) <> 1 AND COALESCE(jl.exchange_rate::numeric, 0) > 0 THEN jl.exchange_rate::numeric
        WHEN COALESCE(v.exchange_rate::numeric, 1) <> 1 AND COALESCE(v.exchange_rate::numeric, 0) > 0 THEN v.exchange_rate::numeric
        ELSE 1::numeric
      END)`;
      const effFxAmtExpr = sql`(CASE
        WHEN ${effCurExpr} = 'INR' THEN 0::numeric
        WHEN ABS(COALESCE(jl.forex_amount::numeric, 0)) > 0.0001 THEN ABS(jl.forex_amount::numeric)
        WHEN ${effRateExpr} > 0 THEN ABS(jl.debit::numeric - jl.credit::numeric) / ${effRateExpr}
        ELSE 0::numeric
      END)`;
      const effFxSignedExpr = sql`(CASE
        WHEN ${effCurExpr} = 'INR' THEN 0::numeric
        WHEN jl.debit::numeric >= jl.credit::numeric THEN ${effFxAmtExpr}
        ELSE -${effFxAmtExpr}
      END)`;
      const vTypeCond =
        vTypeFilter && vTypeFilter !== "ALL"
          ? sql`v.voucher_type = ${vTypeFilter}`
          : sql`TRUE`;
      const effGstinExpr = sql`UPPER(TRIM(COALESCE(v.party_gstin, '')))`;
      const gstinCond =
        gstinFilter === "UNREG"
          ? sql`LENGTH(${effGstinExpr}) <> 15`
          : gstinFilter !== "ALL"
            ? sql`${effGstinExpr} = ${gstinFilter}`
            : sql`TRUE`;
      const fxCond =
        currencyFilter === "INR"
          ? sql`${effCurExpr} = 'INR'`
          : currencyFilter !== "ALL"
            ? sql`${effCurExpr} = ${currencyFilter}`
            : fxOnly
              ? sql`(COALESCE(v.currency_code,'INR') <> 'INR' OR COALESCE(v.exchange_rate::numeric, 1) <> 1 OR COALESCE(jl.currency_code,'INR') <> 'INR')`
              : sql`TRUE`;
      const sPat = stmtSearch ? `%${stmtSearch}%` : "";
      const stmtSearchCond = stmtSearch
        ? sql`(v.voucher_number ILIKE ${sPat} OR v.party_name ILIKE ${sPat} OR v.narration ILIKE ${sPat} OR v.supplier_invoice_no ILIKE ${sPat} OR jl.description ILIKE ${sPat})`
        : sql`TRUE`;
      const stmtLimit = isExport ? 100000 : pageSize;
      const stmtOffset = isExport ? 0 : offset;

      // Compute opening/closing & transactions strictly for the selected date range (or full span when allDates=true)
      let effFrom = from;
      let effTo = to;
      if (effFrom > effTo) {
        const tmp = effFrom;
        effFrom = effTo;
        effTo = tmp;
      }
      if (allDates) {
        const spanRes = await db.execute(sql`
          SELECT COALESCE(MIN(v.posting_date), ${from}) AS min_date, COALESCE(MAX(v.posting_date), ${to}) AS max_date
          FROM journal_lines jl
          JOIN vouchers v ON v.id = jl.voucher_id
          WHERE jl.tenant_id = ${tenantId}::uuid
            AND v.tenant_id = ${tenantId}::uuid
            AND jl.account_id ${accIdInSql}
            AND ${statusCond}
            AND ${vchEntCond}
        `);
        const sp = rowsOf(spanRes)[0];
        if (sp?.min_date) effFrom = String(sp.min_date);
        if (sp?.max_date) effTo = String(sp.max_date);
      }

      const [accRes, opRes, fxCurRes, totRes, vTypeCountsRes, gstinCountsRes, monthlyRes, linesRes] = await Promise.all([
        db.execute(sql`
          SELECT a.id, a.name, a.gl_code, a.account_group, a.sub_group,
                 COALESCE(NULLIF(a.parent_group_name,''), a.sub_group, a.account_group) AS parent_group_name,
                 ${signedOpeningExpr("a")} AS master_opening_net,
                 a.entity_id,
                 e.company_code AS entity_code, e.name AS entity_name,
                 COALESCE((
                   SELECT MAX(UPPER(TRIM(p.gstin)))
                   FROM party_profiles p
                   WHERE p.tenant_id = ${tenantId}::uuid
                     AND (p.entity_id = a.entity_id OR p.entity_id IS NULL)
                     AND LOWER(TRIM(p.name)) = LOWER(TRIM(a.name))
                     AND LENGTH(TRIM(COALESCE(p.gstin,''))) = 15
                 ), '') AS gstin
          FROM chart_of_accounts a
          LEFT JOIN entities e ON e.id = a.entity_id
          WHERE a.tenant_id = ${tenantId}::uuid AND a.id ${accIdInSql} AND ${coaEntCond}
        `),
        db.execute(sql`
          SELECT COALESCE(SUM(jl.debit::numeric - jl.credit::numeric), 0)::numeric AS prior_net
          FROM journal_lines jl
          JOIN vouchers v ON v.id = jl.voucher_id
          WHERE jl.tenant_id = ${tenantId}::uuid
            AND v.tenant_id = ${tenantId}::uuid
            AND jl.account_id ${accIdInSql}
            AND ${statusCond}
            AND ${vchEntCond}
            AND v.posting_date < ${effFrom}
        `),
        db.execute(sql`
          SELECT
            ${effCurExpr} AS cur,
            COUNT(*)::int AS all_fx_cnt,
            COUNT(*) FILTER (WHERE v.posting_date >= ${effFrom} AND v.posting_date <= ${effTo} AND ${vTypeCond} AND ${stmtSearchCond})::int AS period_fx_cnt,
            COALESCE(SUM(${effFxSignedExpr}) FILTER (WHERE v.posting_date < ${effFrom}), 0)::numeric AS opening_fx,
            COALESCE(SUM(CASE WHEN jl.debit::numeric > 0 THEN ${effFxAmtExpr} ELSE 0 END) FILTER (WHERE v.posting_date >= ${effFrom} AND v.posting_date <= ${effTo} AND ${vTypeCond} AND ${stmtSearchCond}), 0)::numeric AS period_fx_dr,
            COALESCE(SUM(CASE WHEN jl.credit::numeric > 0 THEN ${effFxAmtExpr} ELSE 0 END) FILTER (WHERE v.posting_date >= ${effFrom} AND v.posting_date <= ${effTo} AND ${vTypeCond} AND ${stmtSearchCond}), 0)::numeric AS period_fx_cr,
            COALESCE(AVG(${effRateExpr}) FILTER (WHERE v.posting_date >= ${effFrom} AND v.posting_date <= ${effTo} AND ${effRateExpr} > 0), AVG(${effRateExpr}))::numeric AS avg_rate
          FROM journal_lines jl
          JOIN vouchers v ON v.id = jl.voucher_id
          WHERE jl.tenant_id = ${tenantId}::uuid
            AND v.tenant_id = ${tenantId}::uuid
            AND jl.account_id ${accIdInSql}
            AND ${statusCond}
            AND ${vchEntCond}
            AND ${effCurExpr} <> 'INR'
          GROUP BY 1
          ORDER BY all_fx_cnt DESC, cur ASC
        `),
        db.execute(sql`
          SELECT
            COUNT(*)::int AS line_count,
            COUNT(*) FILTER (WHERE ${effCurExpr} <> 'INR')::int AS fx_line_count,
            COALESCE(SUM(jl.debit::numeric), 0)::numeric AS period_dr,
            COALESCE(SUM(jl.credit::numeric), 0)::numeric AS period_cr
          FROM journal_lines jl
          JOIN vouchers v ON v.id = jl.voucher_id
          WHERE jl.tenant_id = ${tenantId}::uuid
            AND v.tenant_id = ${tenantId}::uuid
            AND jl.account_id ${accIdInSql}
            AND ${statusCond}
            AND ${vchEntCond}
            AND v.posting_date >= ${effFrom}
            AND v.posting_date <= ${effTo}
            AND ${vTypeCond}
            AND ${gstinCond}
            AND ${fxCond}
            AND ${stmtSearchCond}
        `),
        db.execute(sql`
          SELECT
            UPPER(COALESCE(NULLIF(TRIM(v.voucher_type), ''), 'OTHER')) AS vtype,
            COUNT(*)::int AS cnt
          FROM journal_lines jl
          JOIN vouchers v ON v.id = jl.voucher_id
          WHERE jl.tenant_id = ${tenantId}::uuid
            AND v.tenant_id = ${tenantId}::uuid
            AND jl.account_id ${accIdInSql}
            AND ${statusCond}
            AND ${vchEntCond}
            AND v.posting_date >= ${effFrom}
            AND v.posting_date <= ${effTo}
            AND ${gstinCond}
            AND ${fxCond}
            AND ${stmtSearchCond}
          GROUP BY 1
        `),
        db.execute(sql`
          SELECT
            CASE WHEN LENGTH(${effGstinExpr}) = 15 THEN ${effGstinExpr} ELSE 'UNREG' END AS gstin_key,
            COUNT(*)::int AS cnt,
            COALESCE(SUM(jl.debit::numeric), 0)::numeric AS dr,
            COALESCE(SUM(jl.credit::numeric), 0)::numeric AS cr
          FROM journal_lines jl
          JOIN vouchers v ON v.id = jl.voucher_id
          WHERE jl.tenant_id = ${tenantId}::uuid
            AND v.tenant_id = ${tenantId}::uuid
            AND jl.account_id ${accIdInSql}
            AND ${statusCond}
            AND ${vchEntCond}
            AND v.posting_date >= ${effFrom}
            AND v.posting_date <= ${effTo}
            AND ${vTypeCond}
            AND ${fxCond}
            AND ${stmtSearchCond}
          GROUP BY 1
          ORDER BY cnt DESC, gstin_key ASC
        `),
        isExport
          ? Promise.resolve([])
          : db.execute(sql`
              SELECT
                LEFT(v.posting_date, 7) AS month_key,
                COUNT(DISTINCT v.id)::int AS v_cnt,
                COALESCE(SUM(jl.debit::numeric), 0)::numeric AS dr,
                COALESCE(SUM(jl.credit::numeric), 0)::numeric AS cr,
                COALESCE(SUM(CASE WHEN jl.debit::numeric > 0 THEN ${effFxAmtExpr} ELSE 0 END), 0)::numeric AS fx_dr,
                COALESCE(SUM(CASE WHEN jl.credit::numeric > 0 THEN ${effFxAmtExpr} ELSE 0 END), 0)::numeric AS fx_cr
              FROM journal_lines jl
              JOIN vouchers v ON v.id = jl.voucher_id
              WHERE jl.tenant_id = ${tenantId}::uuid
                AND v.tenant_id = ${tenantId}::uuid
                AND jl.account_id ${accIdInSql}
                AND ${statusCond}
                AND ${vchEntCond}
                AND v.posting_date >= ${effFrom}
                AND v.posting_date <= ${effTo}
                AND ${vTypeCond}
                AND ${gstinCond}
                AND ${fxCond}
                AND ${stmtSearchCond}
              GROUP BY 1
              ORDER BY 1 ASC
            `),
        db.execute(sql`
          WITH ordered AS (
            SELECT
              jl.id AS line_id,
              v.id AS voucher_id,
              v.posting_date,
              v.created_at AS v_created_at,
              v.voucher_number,
              v.voucher_type,
              v.party_name,
              ${effGstinExpr} AS party_gstin,
              COALESCE(UPPER(TRIM(v.gst_recon_status)), '') AS gst_recon_status,
              e.company_code AS entity_code,
              COALESCE(NULLIF(v.narration,''), NULLIF(jl.description,''), '') AS narration,
              ${effCurExpr} AS currency_code,
              ${effRateExpr} AS exchange_rate,
              ${effFxAmtExpr} AS forex_amount,
              (ABS(COALESCE(jl.forex_amount::numeric, 0)) <= 0.0001 AND ${effCurExpr} <> 'INR' AND ${effFxAmtExpr} > 0) AS forex_derived,
              jl.debit::numeric AS debit,
              jl.credit::numeric AS credit,
              SUM(jl.debit::numeric - jl.credit::numeric) OVER (ORDER BY v.posting_date ASC, v.created_at ASC, jl.id ASC) AS cum_delta,
              SUM(${effFxSignedExpr}) OVER (PARTITION BY ${effCurExpr} ORDER BY v.posting_date ASC, v.created_at ASC, jl.id ASC) AS cum_fx_delta
            FROM journal_lines jl
            JOIN vouchers v ON v.id = jl.voucher_id
            LEFT JOIN entities e ON e.id = v.entity_id
            WHERE jl.tenant_id = ${tenantId}::uuid
              AND v.tenant_id = ${tenantId}::uuid
              AND jl.account_id ${accIdInSql}
              AND ${statusCond}
              AND ${vchEntCond}
              AND v.posting_date >= ${effFrom}
              AND v.posting_date <= ${effTo}
              AND ${vTypeCond}
              AND ${gstinCond}
              AND ${fxCond}
              AND ${stmtSearchCond}
          )
          SELECT * FROM ordered
          ORDER BY posting_date ASC, v_created_at ASC, line_id ASC
          LIMIT ${stmtLimit} OFFSET ${stmtOffset}
        `),
      ]);

      const accRows = rowsOf(accRes);
      if (accRows.length === 0) return NextResponse.json({ error: "Ledger not found" }, { status: 404 });
      const acc = accRows[0];
      const masterOpSum = accRows.reduce((s, r) => s + Number(r.master_opening_net || 0), 0);
      const openingNet = masterOpSum + Number(rowsOf(opRes)[0]?.prior_net || 0);
      const tot = rowsOf(totRes)[0] ?? {};
      const periodDr = Number(tot.period_dr || 0);
      const periodCr = Number(tot.period_cr || 0);
      const closingNet = openingNet + periodDr - periodCr;
      const voucherTypeCounts: Record<string, number> = {};
      let allTypesCount = 0;
      for (const vr of rowsOf(vTypeCountsRes)) {
        const vt = String(vr.vtype || "").trim().toUpperCase();
        const cnt = Number(vr.cnt || 0);
        if (vt && cnt > 0) {
          voucherTypeCounts[vt] = (voucherTypeCounts[vt] || 0) + cnt;
          allTypesCount += cnt;
        }
      }
      const availableGstins: Array<{ gstin: string; count: number; debit: number; credit: number }> = [];
      let unregGstinCount = 0;
      let allGstinsCount = 0;
      for (const gr of rowsOf(gstinCountsRes)) {
        const gk = String(gr.gstin_key || "").trim().toUpperCase();
        const cnt = Number(gr.cnt || 0);
        if (cnt <= 0) continue;
        allGstinsCount += cnt;
        if (gk === "UNREG" || gk.length !== 15) {
          unregGstinCount += cnt;
        } else {
          availableGstins.push({
            gstin: gk,
            count: cnt,
            debit: Number(gr.dr || 0),
            credit: Number(gr.cr || 0),
          });
        }
      }
      const pageRows = rowsOf(linesRes);

      const currencySummary = rowsOf(fxCurRes).map((r) => {
        const cur = String(r.cur || "").toUpperCase();
        const opFx = Number(r.opening_fx || 0);
        const drFx = Number(r.period_fx_dr || 0);
        const crFx = Number(r.period_fx_cr || 0);
        return {
          currencyCode: cur,
          openingForex: Number(opFx.toFixed(4)),
          periodFxDr: Number(drFx.toFixed(4)),
          periodFxCr: Number(crFx.toFixed(4)),
          closingForex: Number((opFx + drFx - crFx).toFixed(4)),
          allTimeFxCount: Number(r.all_fx_cnt || 0),
          fxCount: Number(r.period_fx_cnt || 0),
          avgRate: Number(Number(r.avg_rate || 1).toFixed(4)),
        };
      });
      const availableCurrencies = currencySummary.map((c) => c.currencyCode);
      const openingFxByCur = new Map(currencySummary.map((c) => [c.currencyCode, c.openingForex]));
      const activeFxCur =
        currencyFilter !== "ALL" && currencyFilter !== "INR"
          ? currencyFilter
          : availableCurrencies.length === 1
            ? availableCurrencies[0]
            : null;
      const activeFxSummary = activeFxCur
        ? currencySummary.find((c) => c.currencyCode === activeFxCur) || {
            currencyCode: activeFxCur,
            openingForex: 0,
            periodFxDr: 0,
            periodFxCr: 0,
            closingForex: 0,
            allTimeFxCount: 0,
            fxCount: 0,
            avgRate: 1,
          }
        : null;

      // Build chronological Month-Wise Summary with exact running balances (INR + primary/selected Forex)
      let mRun = openingNet;
      let mFxRun = activeFxSummary?.openingForex || 0;
      const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const monthlySummary = rowsOf(monthlyRes).map((m) => {
        const mk = String(m.month_key || "");
        const [yy, mm] = mk.split("-").map(Number);
        const label = yy && mm >= 1 && mm <= 12 ? `${monthNames[mm - 1]} ${yy}` : mk;
        const mOp = mRun;
        const dr = Number(m.dr || 0);
        const cr = Number(m.cr || 0);
        mRun = mRun + dr - cr;
        const mFxOp = mFxRun;
        const fxDr = Number(m.fx_dr || 0);
        const fxCr = Number(m.fx_cr || 0);
        mFxRun = mFxRun + fxDr - fxCr;
        return {
          monthKey: mk,
          monthLabel: label,
          openingNet: mOp,
          debit: dr,
          credit: cr,
          closingNet: mRun,
          fxOpeningNet: mFxOp,
          fxDebit: fxDr,
          fxCredit: fxCr,
          fxClosingNet: mFxRun,
          voucherCount: Number(m.v_cnt || 0),
        };
      });

      // When period returns 0 entries, tell user exact available date span (2ms!)
      let availableRange: { minDate: string; maxDate: string; totalCount: number } | null = null;
      if (pageRows.length === 0 && !isExport) {
        const rangeRes = await db.execute(sql`
          SELECT
            COALESCE(MIN(v.posting_date), '') AS min_date,
            COALESCE(MAX(v.posting_date), '') AS max_date,
            COUNT(DISTINCT v.id)::int AS total_cnt
          FROM journal_lines jl
          JOIN vouchers v ON v.id = jl.voucher_id
          WHERE jl.tenant_id = ${tenantId}::uuid
            AND v.tenant_id = ${tenantId}::uuid
            AND jl.account_id ${accIdInSql}
            AND ${statusCond}
            AND ${vchEntCond}
        `);
        const rr = rowsOf(rangeRes)[0];
        if (rr && Number(rr.total_cnt || 0) > 0) {
          availableRange = {
            minDate: String(rr.min_date || ""),
            maxDate: String(rr.max_date || ""),
            totalCount: Number(rr.total_cnt || 0),
          };
        }
      }

      // Fetch opposite / split ledger lines for ONLY the displayed page vouchers (~10ms)
      const splitByVoucher = new Map<string, Array<{ accountName: string; debit: number; credit: number }>>();
      const vIds = Array.from(new Set(pageRows.map((r) => String(r.voucher_id)).filter((id) => UUID_RE.test(id))));
      if (vIds.length > 0 && !isExport) {
        const spRes = await db.execute(sql`
          SELECT jl.voucher_id, a.name AS account_name, jl.account_id, jl.debit::numeric AS debit, jl.credit::numeric AS credit
          FROM journal_lines jl
          JOIN chart_of_accounts a ON a.id = jl.account_id
          WHERE jl.tenant_id = ${tenantId}::uuid
            AND jl.voucher_id IN (${sql.join(vIds.map((id) => sql`${id}::uuid`), sql`, `)})
            AND NOT (jl.account_id ${accIdInSql})
          ORDER BY (jl.debit + jl.credit) DESC
        `);
        for (const s of rowsOf(spRes)) {
          const vid = String(s.voucher_id);
          const list = splitByVoucher.get(vid) ?? [];
          list.push({
            accountName: String(s.account_name || ""),
            debit: Number(s.debit || 0),
            credit: Number(s.credit || 0),
          });
          splitByVoucher.set(vid, list);
        }
      }

      const stmtRows = pageRows.map((r) => {
        const vid = String(r.voucher_id);
        const splits = splitByVoucher.get(vid) ?? [];
        const curCode = String(r.currency_code || "INR").toUpperCase();
        const dr = Number(r.debit || 0);
        const cr = Number(r.credit || 0);
        const fxAmt = Number(r.forex_amount || 0);
        const fxDr = curCode !== "INR" && dr > 0 ? fxAmt : 0;
        const fxCr = curCode !== "INR" && cr > 0 ? fxAmt : 0;
        const opFx = curCode !== "INR" ? openingFxByCur.get(curCode) || 0 : 0;
        return {
          lineId: String(r.line_id),
          voucherId: vid,
          postingDate: String(r.posting_date || ""),
          voucherNumber: String(r.voucher_number || ""),
          voucherType: String(r.voucher_type || ""),
          partyName: String(r.party_name || ""),
          partyGstin: String(r.party_gstin || ""),
          gstReconStatus: String(r.gst_recon_status || ""),
          entityCode: String(r.entity_code || ""),
          particulars: splits[0]?.accountName || String(r.party_name || r.voucher_type || ""),
          narration: String(r.narration || ""),
          currencyCode: curCode,
          exchangeRate: Number(r.exchange_rate || 1),
          forexAmount: fxAmt,
          forexDerived: Boolean(r.forex_derived),
          forexDebit: Number(fxDr.toFixed(4)),
          forexCredit: Number(fxCr.toFixed(4)),
          runningForexBalance: curCode !== "INR" ? Number((opFx + Number(r.cum_fx_delta || 0)).toFixed(4)) : 0,
          debit: dr,
          credit: cr,
          runningBalance: openingNet + Number(r.cum_delta || 0),
          splitLines: detailed ? splits : [],
        };
      });

      const entityCodes = Array.from(new Set(accRows.map((r) => String(r.entity_code || "")).filter(Boolean))).sort();
      const displayName = isCombined
        ? `${String(acc.name || "Unified GSTIN Ledger")} (Combined ×${accRows.length})`
        : String(acc.name || "");

      if (exportXls) {
        const showFxCols = currencyMode !== "INR" || fxOnly || (currencyFilter !== "ALL" && currencyFilter !== "INR") || availableCurrencies.length > 0;
        if (currencyMode === "FOREX" && activeFxSummary) {
          const fc = activeFxSummary.currencyCode;
          const opFx = activeFxSummary.openingForex;
          const clFx = activeFxSummary.closingForex;
          const opRow = [effFrom, isCombined ? `${entityCodes.length} Co.` : String(acc.entity_code || ""), "Opening Balance (B/F)", "B/F", "OPENING", "", fc, 1, opFx > 0.0001 ? Number(opFx.toFixed(4)) : "", opFx < -0.0001 ? Number(Math.abs(opFx).toFixed(4)) : "", Number(Math.abs(opFx).toFixed(4)), Math.abs(opFx) < 0.0001 ? "" : opFx >= 0 ? "Dr" : "Cr", openingNet > 0.005 ? Number(openingNet.toFixed(2)) : "", openingNet < -0.005 ? Number(Math.abs(openingNet).toFixed(2)) : ""];
          return xlsResponse(
            `Ledger_${displayName}_${fc}_${effFrom}_to_${effTo}.xls`,
            `Ledger (${fc})`,
            `${displayName} — Foreign Currency (${fc}) Ledger Statement`,
            `Period: ${effFrom} to ${effTo} | Entries: ${stmtRows.length} | Closing (${fc}): ${Math.abs(clFx).toFixed(2)} ${clFx >= 0 ? "Dr" : "Cr"}`,
            ["Date", "Company", "Particulars", "Vch Type", "Vch No", "Narration", "Currency", "Exch Rate", `Debit (${fc})`, `Credit (${fc})`, `Balance (${fc})`, "Dr/Cr", "Debit (INR)", "Credit (INR)"],
            [
              opRow,
              ...stmtRows.map((ln) => [
                ln.postingDate,
                ln.entityCode,
                ln.particulars,
                ln.voucherType,
                ln.voucherNumber,
                ln.narration,
                ln.currencyCode,
                Number(ln.exchangeRate.toFixed(4)),
                ln.forexDebit > 0 ? Number(ln.forexDebit.toFixed(4)) : "",
                ln.forexCredit > 0 ? Number(ln.forexCredit.toFixed(4)) : "",
                ln.currencyCode !== "INR" ? Number(Math.abs(ln.runningForexBalance).toFixed(4)) : "",
                ln.currencyCode !== "INR" && Math.abs(ln.runningForexBalance) >= 0.0001 ? (ln.runningForexBalance >= 0 ? "Dr" : "Cr") : "",
                ln.debit > 0 ? Number(ln.debit.toFixed(2)) : "",
                ln.credit > 0 ? Number(ln.credit.toFixed(2)) : "",
              ]),
            ],
            new Set([7, 8, 9, 10, 12, 13]),
            [effTo, "", `TOTAL / Closing (${fc})`, `${stmtRows.length} Rows`, "", "", fc, "", Number(activeFxSummary.periodFxDr.toFixed(4)), Number(activeFxSummary.periodFxCr.toFixed(4)), Number(Math.abs(clFx).toFixed(4)), Math.abs(clFx) < 0.0001 ? "" : clFx >= 0 ? "Dr" : "Cr", Number(periodDr.toFixed(2)), Number(periodCr.toFixed(2))]
          );
        }
        const opRow = [effFrom, isCombined ? `${entityCodes.length} Co.` : String(acc.entity_code || ""), "Opening Balance (B/F)", "B/F", "OPENING", "", "INR", 1, ...(showFxCols ? ["", "", "", ""] : []), openingNet > 0.005 ? Number(openingNet.toFixed(2)) : "", openingNet < -0.005 ? Number(Math.abs(openingNet).toFixed(2)) : "", Number(Math.abs(openingNet).toFixed(2)), Math.abs(openingNet) < 0.005 ? "" : openingNet >= 0 ? "Dr" : "Cr"];
        return xlsResponse(
          `Ledger_${displayName}_${effFrom}_to_${effTo}.xls`,
          "Ledger Statement",
          `${displayName} — End-to-End Ledger Statement`,
          `Period: ${effFrom} to ${effTo} | Entries: ${stmtRows.length} | Closing: ${Math.abs(closingNet).toFixed(2)} ${closingNet >= 0 ? "Dr" : "Cr"}`,
          ["Date", "Company", "Particulars", "Vch Type", "Vch No", "Narration", "Currency", "Exch Rate", ...(showFxCols ? ["Forex Dr", "Forex Cr", "Forex Bal", "FX Dr/Cr"] : []), "Debit (INR)", "Credit (INR)", "Running Balance", "Dr/Cr"],
          [
            opRow,
            ...stmtRows.map((ln) => [
              ln.postingDate,
              ln.entityCode,
              ln.particulars,
              ln.voucherType,
              ln.voucherNumber,
              ln.narration,
              ln.currencyCode,
              Number(ln.exchangeRate.toFixed(4)),
              ...(showFxCols
                ? [
                    ln.currencyCode !== "INR" && ln.forexDebit > 0 ? Number(ln.forexDebit.toFixed(4)) : "",
                    ln.currencyCode !== "INR" && ln.forexCredit > 0 ? Number(ln.forexCredit.toFixed(4)) : "",
                    ln.currencyCode !== "INR" ? Number(Math.abs(ln.runningForexBalance).toFixed(4)) : "",
                    ln.currencyCode !== "INR" && Math.abs(ln.runningForexBalance) >= 0.0001 ? (ln.runningForexBalance >= 0 ? "Dr" : "Cr") : "",
                  ]
                : []),
              ln.debit > 0 ? Number(ln.debit.toFixed(2)) : "",
              ln.credit > 0 ? Number(ln.credit.toFixed(2)) : "",
              Number(Math.abs(ln.runningBalance).toFixed(2)),
              Math.abs(ln.runningBalance) < 0.005 ? "" : ln.runningBalance >= 0 ? "Dr" : "Cr",
            ]),
          ],
          showFxCols ? new Set([7, 8, 9, 10, 12, 13, 14]) : new Set([7, 8, 9, 10]),
          [effTo, "", "TOTAL / Closing Balance (C/F)", `${stmtRows.length} Rows`, "", "", "", "", ...(showFxCols ? [activeFxSummary ? Number(activeFxSummary.periodFxDr.toFixed(4)) : "", activeFxSummary ? Number(activeFxSummary.periodFxCr.toFixed(4)) : "", activeFxSummary ? Number(Math.abs(activeFxSummary.closingForex).toFixed(4)) : "", activeFxSummary && Math.abs(activeFxSummary.closingForex) >= 0.0001 ? (activeFxSummary.closingForex >= 0 ? "Dr" : "Cr") : ""] : []), Number(periodDr.toFixed(2)), Number(periodCr.toFixed(2)), Number(Math.abs(closingNet).toFixed(2)), Math.abs(closingNet) < 0.005 ? "" : closingNet >= 0 ? "Dr" : "Cr"]
        );
      }

      if (exportCsv) {
        return csvResponse(
          `Ledger_${displayName}_${currencyMode === "FOREX" && activeFxCur ? `${activeFxCur}_` : ""}${effFrom}_to_${effTo}.csv`,
          ["Date", "Company", "Particulars", "Vch Type", "Vch No", "Narration", "Currency", "Exch Rate", "Forex Dr", "Forex Cr", "Forex Running Balance", "Debit (INR)", "Credit (INR)", "Running Balance (INR)"],
          [
            [
              effFrom, "", "Opening Balance (B/F)", "B/F", "OPENING", "",
              activeFxSummary?.currencyCode || "INR", "1",
              activeFxSummary && activeFxSummary.openingForex > 0.0001 ? activeFxSummary.openingForex.toFixed(4) : "",
              activeFxSummary && activeFxSummary.openingForex < -0.0001 ? Math.abs(activeFxSummary.openingForex).toFixed(4) : "",
              activeFxSummary ? `${Math.abs(activeFxSummary.openingForex).toFixed(2)} ${activeFxSummary.openingForex >= 0 ? "Dr" : "Cr"}` : "",
              openingNet > 0.005 ? openingNet.toFixed(2) : "",
              openingNet < -0.005 ? Math.abs(openingNet).toFixed(2) : "",
              `${Math.abs(openingNet).toFixed(2)} ${openingNet >= 0 ? "Dr" : "Cr"}`,
            ],
            ...stmtRows.map((ln) => [
              ln.postingDate,
              ln.entityCode,
              ln.particulars,
              ln.voucherType,
              ln.voucherNumber,
              ln.narration,
              ln.currencyCode,
              ln.exchangeRate.toFixed(4),
              ln.currencyCode !== "INR" && ln.forexDebit > 0 ? ln.forexDebit.toFixed(4) : "",
              ln.currencyCode !== "INR" && ln.forexCredit > 0 ? ln.forexCredit.toFixed(4) : "",
              ln.currencyCode !== "INR" ? `${Math.abs(ln.runningForexBalance).toFixed(2)} ${ln.runningForexBalance >= 0 ? "Dr" : "Cr"}` : "",
              ln.debit > 0 ? ln.debit.toFixed(2) : "",
              ln.credit > 0 ? ln.credit.toFixed(2) : "",
              `${Math.abs(ln.runningBalance).toFixed(2)} ${ln.runningBalance >= 0 ? "Dr" : "Cr"}`,
            ]),
          ]
        );
      }

      return NextResponse.json({
        ok: true,
        mode: "ledger_statement",
        isCombined,
        detailed,
        gstinFilter,
        availableGstins,
        unregGstinCount,
        allGstinsCount,
        currencyFilter,
        currencyMode,
        availableCurrencies,
        currencySummary,
        activeFxSummary,
        period: { from: effFrom, to: effTo },
        page,
        pageSize,
        totalCount: Number(tot.line_count || 0),
        availableRange,
        ledger: {
          id: requestedIds.join(","),
          name: displayName,
          glCode: String(acc.gl_code || ""),
          gstin: String(accRows.find((r) => r.gstin)?.gstin || ""),
          parentGroupName: String(acc.parent_group_name || ""),
          entityId: String(acc.entity_id || ""),
          entityCode: isCombined ? `${entityCodes.length} Co.` : String(acc.entity_code || ""),
          entityName: entityCodes.join(", "),
        },
        summary: { openingNet, periodDr, periodCr, closingNet, fxLineCount: Number(tot.fx_line_count || 0) },
        voucherTypeCounts,
        allTypesCount,
        monthlySummary,
        rows: stmtRows,
      });
    }

    // ── 3b. LEDGER HISTORY (Alt+H): PARTY-WISE + VOUCHER-WISE + SUMMARY + FULL EXCEL/CSV EXPORT ──
    if (mode === "ledger_history") {
      const ledgerIdParam = (url.searchParams.get("ledgerId") || "").trim();
      const ledgerIdsParam = (url.searchParams.get("ledgerIds") || "").trim();
      const historyView = (url.searchParams.get("view") || "party").trim().toLowerCase(); // party | voucher
      const histSearch = (url.searchParams.get("search") || "").trim();
      const requestedIds = Array.from(
        new Set(
          (ledgerIdsParam ? ledgerIdsParam.split(",") : [ledgerIdParam])
            .map((s) => s.trim())
            .filter((s) => UUID_RE.test(s))
        )
      ).slice(0, 50);
      if (requestedIds.length === 0) {
        return NextResponse.json({ error: "Valid ledgerId or ledgerIds UUID required" }, { status: 400 });
      }
      const accIdInSql = sql`IN (${sql.join(requestedIds.map((id) => sql`${id}::uuid`), sql`, `)})`;
      const sPat = histSearch ? `%${histSearch}%` : "";
      const vSearchCond = histSearch
        ? sql`(v.voucher_number ILIKE ${sPat} OR v.party_name ILIKE ${sPat} OR v.narration ILIKE ${sPat} OR v.voucher_type ILIKE ${sPat})`
        : sql`TRUE`;
      const histLimit = isExport ? 100000 : pageSize;
      const histOffset = isExport ? 0 : offset;

      const [accInfoRes, summaryRes, partyRes, vchCountRes, vchRes] = await Promise.all([
        db.execute(sql`
          SELECT a.id, a.name, a.gl_code,
                 COALESCE(NULLIF(a.parent_group_name,''), a.sub_group, a.account_group) AS parent_group_name,
                 e.company_code AS entity_code, e.name AS entity_name,
                 COALESCE(e.entity_role, 'STANDALONE') AS entity_role,
                 COALESCE(pe.name, '') AS parent_entity_name
          FROM chart_of_accounts a
          LEFT JOIN entities e ON e.id = a.entity_id
          LEFT JOIN entities pe ON pe.id = e.parent_entity_id
          WHERE a.tenant_id = ${tenantId}::uuid AND a.id ${accIdInSql} AND ${coaEntCond}
        `),
        db.execute(sql`
          SELECT
            COALESCE(MIN(v.posting_date), '') AS first_date,
            COALESCE(MAX(v.posting_date), '') AS last_date,
            COUNT(DISTINCT v.id)::int AS total_vouchers,
            COUNT(DISTINCT v.id) FILTER (WHERE v.status = 'POSTED')::int AS posted_vouchers,
            COUNT(DISTINCT v.id) FILTER (WHERE v.status = 'CANCELLED')::int AS cancelled_vouchers,
            COUNT(DISTINCT v.id) FILTER (WHERE v.status = 'OPTIONAL')::int AS optional_vouchers,
            COALESCE(SUM(CASE WHEN v.status = 'POSTED' THEN jl.debit::numeric ELSE 0 END), 0)::numeric AS total_dr,
            COALESCE(SUM(CASE WHEN v.status = 'POSTED' THEN jl.credit::numeric ELSE 0 END), 0)::numeric AS total_cr
          FROM journal_lines jl
          JOIN vouchers v ON v.id = jl.voucher_id
          WHERE jl.tenant_id = ${tenantId}::uuid
            AND v.tenant_id = ${tenantId}::uuid
            AND jl.account_id ${accIdInSql}
            AND ${vchEntCond}
        `),
        db.execute(sql`
          WITH opp AS (
            SELECT jl2.voucher_id, MAX(a2.name) AS opp_name
            FROM journal_lines jl2
            JOIN chart_of_accounts a2 ON a2.id = jl2.account_id
            WHERE jl2.tenant_id = ${tenantId}::uuid
              AND NOT (jl2.account_id ${accIdInSql})
              AND jl2.voucher_id IN (
                SELECT DISTINCT voucher_id FROM journal_lines
                WHERE tenant_id = ${tenantId}::uuid AND account_id ${accIdInSql}
              )
            GROUP BY jl2.voucher_id
          )
          SELECT
            COALESCE(NULLIF(TRIM(v.party_name), ''), opp.opp_name, 'General / Contra') AS party_name,
            COALESCE(MAX(NULLIF(TRIM(v.party_gstin), '')), '') AS party_gstin,
            COUNT(DISTINCT v.id)::int AS voucher_count,
            MIN(v.posting_date) AS first_date,
            MAX(v.posting_date) AS last_date,
            COALESCE(SUM(CASE WHEN v.status = 'POSTED' THEN jl.debit::numeric ELSE 0 END), 0)::numeric AS total_dr,
            COALESCE(SUM(CASE WHEN v.status = 'POSTED' THEN jl.credit::numeric ELSE 0 END), 0)::numeric AS total_cr
          FROM journal_lines jl
          JOIN vouchers v ON v.id = jl.voucher_id
          LEFT JOIN opp ON opp.voucher_id = v.id
          WHERE jl.tenant_id = ${tenantId}::uuid
            AND v.tenant_id = ${tenantId}::uuid
            AND jl.account_id ${accIdInSql}
            AND ${vchEntCond}
          GROUP BY 1
          ORDER BY (COALESCE(SUM(CASE WHEN v.status = 'POSTED' THEN jl.debit::numeric ELSE 0 END), 0) + COALESCE(SUM(CASE WHEN v.status = 'POSTED' THEN jl.credit::numeric ELSE 0 END), 0)) DESC, 1 ASC
        `),
        db.execute(sql`
          SELECT COUNT(DISTINCT v.id)::int AS cnt
          FROM journal_lines jl
          JOIN vouchers v ON v.id = jl.voucher_id
          WHERE jl.tenant_id = ${tenantId}::uuid
            AND v.tenant_id = ${tenantId}::uuid
            AND jl.account_id ${accIdInSql}
            AND ${vchEntCond}
            AND ${vSearchCond}
        `),
        db.execute(sql`
          SELECT
            v.id AS voucher_id,
            v.posting_date,
            v.voucher_number,
            v.voucher_type,
            v.status,
            COALESCE(v.party_name, '') AS party_name,
            COALESCE(v.party_gstin, '') AS party_gstin,
            COALESCE(e.company_code, '') AS entity_code,
            COALESCE(e.name, '') AS entity_name,
            COALESCE(v.currency_code, 'INR') AS currency_code,
            COALESCE(v.exchange_rate::numeric, 1) AS exchange_rate,
            COALESCE(SUM(jl.forex_amount::numeric), 0)::numeric AS forex_amount,
            COALESCE(SUM(jl.debit::numeric), 0)::numeric AS debit,
            COALESCE(SUM(jl.credit::numeric), 0)::numeric AS credit,
            COALESCE(NULLIF(v.narration, ''), '') AS narration
          FROM journal_lines jl
          JOIN vouchers v ON v.id = jl.voucher_id
          LEFT JOIN entities e ON e.id = v.entity_id
          WHERE jl.tenant_id = ${tenantId}::uuid
            AND v.tenant_id = ${tenantId}::uuid
            AND jl.account_id ${accIdInSql}
            AND ${vchEntCond}
            AND ${vSearchCond}
          GROUP BY v.id, v.posting_date, v.voucher_number, v.voucher_type, v.status, v.party_name, v.party_gstin, e.company_code, e.name, v.currency_code, v.exchange_rate, v.narration
          ORDER BY v.posting_date DESC, v.voucher_number DESC
          LIMIT ${histLimit} OFFSET ${histOffset}
        `),
      ]);

      const accInfoRows = rowsOf(accInfoRes);
      if (accInfoRows.length === 0) {
        return NextResponse.json({ error: "Ledger not found" }, { status: 404 });
      }
      const accInfo = accInfoRows[0];
      const ledgerDisplayName =
        accInfoRows.length > 1
          ? `${String(accInfo.name || "")} (Combined ×${accInfoRows.length})`
          : String(accInfo.name || "");

      const qLower = histSearch.toLowerCase();
      const allParties = rowsOf(partyRes)
        .map((p) => {
          const dr = Number(p.total_dr || 0);
          const cr = Number(p.total_cr || 0);
          return {
            partyName: String(p.party_name || ""),
            partyGstin: String(p.party_gstin || ""),
            voucherCount: Number(p.voucher_count || 0),
            firstDate: String(p.first_date || ""),
            lastDate: String(p.last_date || ""),
            totalDr: dr,
            totalCr: cr,
            netDrCr: dr - cr,
          };
        })
        .filter((p) => !qLower || p.partyName.toLowerCase().includes(qLower) || p.partyGstin.toLowerCase().includes(qLower));

      const voucherRows = rowsOf(vchRes).map((v) => ({
        voucherId: String(v.voucher_id),
        postingDate: String(v.posting_date || ""),
        voucherNumber: String(v.voucher_number || ""),
        voucherType: String(v.voucher_type || ""),
        status: String(v.status || ""),
        partyName: String(v.party_name || ""),
        partyGstin: String(v.party_gstin || ""),
        entityCode: String(v.entity_code || ""),
        entityName: String(v.entity_name || ""),
        currencyCode: String(v.currency_code || "INR").toUpperCase(),
        exchangeRate: Number(v.exchange_rate || 1),
        forexAmount: Number(v.forex_amount || 0),
        debit: Number(v.debit || 0),
        credit: Number(v.credit || 0),
        narration: String(v.narration || ""),
      }));

      const sm = rowsOf(summaryRes)[0] ?? {};
      const sumPayload = {
        firstDate: String(sm.first_date || ""),
        lastDate: String(sm.last_date || ""),
        totalVouchers: Number(sm.total_vouchers || 0),
        postedVouchers: Number(sm.posted_vouchers || 0),
        cancelledVouchers: Number(sm.cancelled_vouchers || 0),
        optionalVouchers: Number(sm.optional_vouchers || 0),
        uniqueParties: allParties.length,
        totalDr: Number(sm.total_dr || 0),
        totalCr: Number(sm.total_cr || 0),
      };

      if (exportXls || exportCsv) {
        if (historyView === "voucher") {
          const hdrs = ["Date", "Voucher No", "Type", "Status", "Company", "Party", "Party GSTIN", "Debit", "Credit", "Narration"];
          const rowsArr = voucherRows.map((v) => [v.postingDate, v.voucherNumber, v.voucherType, v.status, v.entityName || v.entityCode, v.partyName, v.partyGstin, Number(v.debit.toFixed(2)), Number(v.credit.toFixed(2)), v.narration]);
          if (exportXls) {
            return xlsResponse(`Ledger_History_Vouchers_${ledgerDisplayName}.xls`, "Voucher History", `${ledgerDisplayName} — Voucher-Wise History`, `${sumPayload.firstDate} to ${sumPayload.lastDate} | Vouchers: ${rowsArr.length}`, hdrs, rowsArr, new Set([7, 8]));
          }
          return csvResponse(`Ledger_History_Vouchers_${ledgerDisplayName}.csv`, hdrs, rowsArr);
        }
        const hdrs = ["Party Name", "Party GSTIN", "Vouchers", "First Date", "Last Date", "Total Dr", "Total Cr", "Net Balance", "Dr/Cr"];
        const rowsArr = allParties.map((p) => [p.partyName, p.partyGstin, p.voucherCount, p.firstDate, p.lastDate, Number(p.totalDr.toFixed(2)), Number(p.totalCr.toFixed(2)), Number(Math.abs(p.netDrCr).toFixed(2)), Math.abs(p.netDrCr) < 0.005 ? "" : p.netDrCr >= 0 ? "Dr" : "Cr"]);
        if (exportXls) {
          return xlsResponse(`Ledger_History_Parties_${ledgerDisplayName}.xls`, "Party History", `${ledgerDisplayName} — Party-Wise History`, `${sumPayload.firstDate} to ${sumPayload.lastDate} | Parties: ${rowsArr.length}`, hdrs, rowsArr, new Set([2, 5, 6, 7]));
        }
        return csvResponse(`Ledger_History_Parties_${ledgerDisplayName}.csv`, hdrs, rowsArr);
      }

      const pagedParties = allParties.slice(offset, offset + pageSize);
      return NextResponse.json({
        ok: true,
        mode: "ledger_history",
        ledger: {
          id: requestedIds.join(","),
          name: ledgerDisplayName,
          glCode: String(accInfo.gl_code || ""),
          parentGroupName: String(accInfo.parent_group_name || ""),
          entityCode: String(accInfo.entity_code || ""),
          entityName: String(accInfo.entity_name || ""),
          entityRole: String(accInfo.entity_role || ""),
          parentEntityName: String(accInfo.parent_entity_name || ""),
        },
        summary: sumPayload,
        page,
        pageSize,
        partyTotalCount: allParties.length,
        parties: pagedParties,
        voucherTotalCount: Number(rowsOf(vchCountRes)[0]?.cnt || 0),
        vouchers: voucherRows,
      });
    }

    // ── 4. STOCK SUMMARY & NEGATIVE STOCK (Fast SQL paginated + per-page last rate) ──
    if (mode === "stock_summary" || mode === "negative_stock") {
      const negativeOnly = mode === "negative_stock" || url.searchParams.get("negativeOnly") === "true";
      const hideZero = url.searchParams.get("hideZero") === "true";
      const stockGroup = (url.searchParams.get("stockGroup") || "").trim();
      const sort = (url.searchParams.get("sort") || (negativeOnly ? "qty_asc" : "name_asc")).trim().toLowerCase();

      const searchPat = search ? `%${search}%` : "";
      const searchCond = search
        ? sql`(i.name ILIKE ${searchPat} OR i.sku ILIKE ${searchPat} OR i.hsn_code ILIKE ${searchPat} OR i.stock_group_name ILIKE ${searchPat})`
        : sql`TRUE`;
      const sgCond = stockGroup && stockGroup !== "ALL"
        ? sql`COALESCE(NULLIF(i.stock_group_name,''), 'Primary') = ${stockGroup}`
        : sql`TRUE`;
      const qtyFilter = negativeOnly
        ? sql`i.qty_on_hand::numeric < 0`
        : hideZero
          ? sql`i.qty_on_hand::numeric <> 0`
          : sql`TRUE`;
      const orderSql =
        sort === "qty_asc"
          ? sql`i.qty_on_hand::numeric ASC, i.name ASC`
          : sort === "qty_desc"
            ? sql`i.qty_on_hand::numeric DESC, i.name ASC`
            : sort === "val_desc"
              ? sql`ABS(i.qty_on_hand::numeric * i.avg_cost::numeric) DESC, i.name ASC`
              : sort === "name_desc"
                ? sql`i.name DESC`
                : sql`i.name ASC`;

      const rowLimit = exportCsv ? 100000 : pageSize;
      const rowOffset = exportCsv ? 0 : offset;

      const [kpiRes, matchedRes, listRes, grpRes] = await Promise.all([
        db.execute(sql`
          SELECT
            COUNT(*)::int AS total_items,
            COUNT(*) FILTER (WHERE i.qty_on_hand::numeric > 0)::int AS positive_items,
            COUNT(*) FILTER (WHERE i.qty_on_hand::numeric < 0)::int AS negative_items,
            COUNT(*) FILTER (WHERE i.qty_on_hand::numeric = 0)::int AS zero_items,
            COALESCE(SUM(i.qty_on_hand::numeric), 0)::numeric AS total_qty,
            COALESCE(SUM(CASE WHEN i.qty_on_hand::numeric < 0 THEN i.qty_on_hand::numeric ELSE 0 END), 0)::numeric AS neg_qty,
            COALESCE(SUM(i.qty_on_hand::numeric * i.avg_cost::numeric), 0)::numeric AS avg_val
          FROM inventory_items i
          WHERE i.tenant_id = ${tenantId}::uuid AND ${itemEntCond}
        `),
        db.execute(sql`
          SELECT COUNT(*)::int AS matched_cnt
          FROM inventory_items i
          WHERE i.tenant_id = ${tenantId}::uuid AND ${itemEntCond} AND ${sgCond} AND ${searchCond} AND ${qtyFilter}
        `),
        db.execute(sql`
          WITH page_items AS (
            SELECT
              i.id, i.sku, i.name, i.hsn_code, i.gst_rate, i.unit,
              COALESCE(NULLIF(i.stock_group_name,''), 'Primary') AS stock_group_name,
              i.qty_on_hand::numeric AS qty_on_hand,
              i.avg_cost::numeric AS avg_cost,
              i.reorder_level::numeric AS reorder_level,
              e.company_code AS entity_code
            FROM inventory_items i
            LEFT JOIN entities e ON e.id = i.entity_id
            WHERE i.tenant_id = ${tenantId}::uuid AND ${itemEntCond} AND ${sgCond} AND ${searchCond} AND ${qtyFilter}
            ORDER BY ${orderSql}
            LIMIT ${rowLimit} OFFSET ${rowOffset}
          )
          SELECT
            p.*,
            COALESCE(lr.last_rate, 0)::numeric AS last_rate
          FROM page_items p
          LEFT JOIN LATERAL (
            SELECT vi.rate::numeric AS last_rate
            FROM voucher_inventory_lines vi
            WHERE vi.item_id = p.id AND vi.rate::numeric > 0
            ORDER BY vi.created_at DESC
            LIMIT 1
          ) lr ON TRUE
        `),
        exportCsv
          ? Promise.resolve([])
          : db.execute(sql`
              SELECT COALESCE(NULLIF(i.stock_group_name,''), 'Primary') AS grp,
                     COUNT(*)::int AS cnt,
                     COUNT(*) FILTER (WHERE i.qty_on_hand::numeric < 0)::int AS neg_cnt
              FROM inventory_items i
              WHERE i.tenant_id = ${tenantId}::uuid AND ${itemEntCond}
              GROUP BY 1
              ORDER BY cnt DESC, grp ASC
              LIMIT 40
            `),
      ]);

      const kpi = rowsOf(kpiRes)[0] ?? {};
      const matched = Number(rowsOf(matchedRes)[0]?.matched_cnt || 0);
      const items = rowsOf(listRes).map((r) => {
        const qty = Number(r.qty_on_hand || 0);
        const avgCost = Number(r.avg_cost || 0);
        const lastRate = Number(r.last_rate || 0);
        const effectiveRate = avgCost > 0 ? avgCost : lastRate;
        return {
          id: String(r.id),
          sku: String(r.sku || ""),
          name: String(r.name || ""),
          hsnCode: String(r.hsn_code || ""),
          gstRate: Number(r.gst_rate || 0),
          unit: String(r.unit || "NOS"),
          stockGroupName: String(r.stock_group_name || "Primary"),
          entityCode: String(r.entity_code || ""),
          qtyOnHand: qty,
          avgCost,
          lastRate,
          effectiveRate,
          estValue: qty * effectiveRate,
          valueBasis: avgCost > 0 ? "AVG_COST" : lastRate > 0 ? "LAST_RATE" : "NO_RATE",
          reorderLevel: Number(r.reorder_level || 0),
          isNegative: qty < 0,
        };
      });

      if (exportCsv) {
        return csvResponse(
          `${negativeOnly ? "Negative_Stock" : "Stock_Summary"}_${today}.csv`,
          ["SKU", "Item Name", "Stock Group", "HSN", "GST %", "Unit", "Entity", "Qty On Hand", "Avg Cost", "Last Rate", "Est Value", "Reorder Level"],
          items.map((x) => [
            x.sku,
            x.name,
            x.stockGroupName,
            x.hsnCode,
            x.gstRate,
            x.unit,
            x.entityCode,
            x.qtyOnHand,
            x.avgCost.toFixed(2),
            x.lastRate.toFixed(2),
            x.estValue.toFixed(2),
            x.reorderLevel,
          ])
        );
      }

      return NextResponse.json({
        ok: true,
        mode: negativeOnly ? "negative_stock" : "stock_summary",
        negativeOnly,
        page,
        pageSize,
        totalCount: matched,
        summary: {
          totalItems: Number(kpi.total_items || 0),
          positiveItems: Number(kpi.positive_items || 0),
          negativeItems: Number(kpi.negative_items || 0),
          zeroItems: Number(kpi.zero_items || 0),
          totalQty: Number(kpi.total_qty || 0),
          negativeQty: Number(kpi.neg_qty || 0),
          avgValuation: Number(kpi.avg_val || 0),
        },
        stockGroups: rowsOf(grpRes).map((g) => ({
          name: String(g.grp || "Primary"),
          count: Number(g.cnt || 0),
          negativeCount: Number(g.neg_cnt || 0),
        })),
        rows: items,
      });
    }

    // ── 5. EXCEPTIONS SUMMARY (SQL counts only across ALL 57k+ vouchers & 21k+ items) ──
    if (mode === "exceptions_summary") {
      const stdGstLedgerList = sql`('Liability Ledger CGST 2.5%','Liability Ledger SGST 2.5%','Liability Ledger IGST 5%','Liability Ledger CGST 6%','Liability Ledger SGST 6%','Liability Ledger IGST 12%','Liability Ledger CGST 9%','Liability Ledger SGST 9%','Liability Ledger IGST 18%','Liability Ledger CGST 14%','Liability Ledger SGST 14%','Liability Ledger IGST 28%','Liability Ledger CGST 20%','Liability Ledger SGST 20%','Liability Ledger IGST 40%','Credit Ledger CGST 2.5%','Credit Ledger SGST 2.5%','Credit Ledger IGST 5%','Credit Ledger CGST 6%','Credit Ledger SGST 6%','Credit Ledger IGST 12%','Credit Ledger CGST 9%','Credit Ledger SGST 9%','Credit Ledger IGST 18%','Credit Ledger CGST 14%','Credit Ledger SGST 14%','Credit Ledger IGST 28%','Credit Ledger CGST 20%','Credit Ledger SGST 20%','Credit Ledger IGST 40%')`;
      const [vxRes, stkRes, nlRes, dupRes, msmeRes, fifo180Res, sameFyDupRes, badGstinRes, legGstRes, complianceRes] = await Promise.all([
        db.execute(sql`
          SELECT
            COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.voucher_type IN ('SALES','PURCHASE') AND ABS(COALESCE(v.total_amount::numeric,0)) >= 50000 AND COALESCE(v.eway_bill_no,'') = '')::int AS missing_eway,
            COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.voucher_type IN ('SALES','PURCHASE') AND COALESCE(v.gst_amount::numeric,0) > 0 AND COALESCE(v.party_gstin,'') = '')::int AS missing_gstin,
            COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.voucher_type = 'PURCHASE' AND COALESCE(v.supplier_invoice_no,'') = '')::int AS missing_supp_inv,
            COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.gst_recon_status = 'UNCERTAIN')::int AS uncertain_gst,
            COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.voucher_type NOT IN ('SALES','PAYMENT','RECEIPT','CONTRA','BANK','STOCK_JOURNAL','PHYSICAL_STOCK') AND NOT EXISTS (SELECT 1 FROM voucher_attachments va WHERE va.voucher_id = v.id AND va.tenant_id = ${tenantId}::uuid))::int AS doc_not_linked,
            COUNT(*) FILTER (WHERE v.status = 'OPTIONAL')::int AS optional_vch,
            COUNT(*) FILTER (WHERE v.status = 'CANCELLED')::int AS cancelled_vch,
            COUNT(*) FILTER (WHERE v.status = 'DRAFT')::int AS draft_vch,
            COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.posting_date > ${today})::int AS post_dated
          FROM vouchers v
          WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond}
        `),
        db.execute(sql`
          WITH alt_mov AS (
            SELECT
              im.item_id,
              COALESCE(SUM(CASE
                WHEN UPPER(im.movement_type) IN ('INWARD','TRANSFER_IN') THEN ABS(COALESCE(im.alt_qty::numeric, 0))
                WHEN UPPER(im.movement_type) IN ('OUTWARD','TRANSFER_OUT') THEN -ABS(COALESCE(im.alt_qty::numeric, 0))
                WHEN UPPER(im.movement_type) = 'PHYSICAL_ADJUST' THEN COALESCE(im.alt_qty::numeric, 0)
                ELSE 0
              END), 0)::numeric AS net_alt_qty,
              COUNT(*) FILTER (WHERE ABS(COALESCE(im.alt_qty::numeric, 0)) > 0)::int AS has_alt_mov
            FROM inventory_movements im
            WHERE im.tenant_id = ${tenantId}::uuid
            GROUP BY im.item_id
          )
          SELECT
            COUNT(*) FILTER (
              WHERE i.qty_on_hand::numeric < -0.0001
                 OR (COALESCE(am.has_alt_mov, 0) > 0 AND am.net_alt_qty < -0.0001)
            )::int AS negative_stock,
            COUNT(*) FILTER (WHERE COALESCE(i.hsn_code,'') = '' AND i.gst_rate::numeric > 0)::int AS missing_hsn
          FROM inventory_items i
          LEFT JOIN alt_mov am ON am.item_id = i.id
          WHERE i.tenant_id = ${tenantId}::uuid AND ${itemEntCond}
        `),
        db.execute(sql`
          WITH bal AS (
            SELECT a.id,
                   ${signedOpeningExpr("a")} + COALESCE(SUM(CASE WHEN v.id IS NOT NULL THEN jl.debit::numeric - jl.credit::numeric ELSE 0 END), 0)::numeric AS net_dr
            FROM chart_of_accounts a
            LEFT JOIN journal_lines jl ON jl.account_id = a.id AND jl.tenant_id = ${tenantId}::uuid
            LEFT JOIN vouchers v ON v.id = jl.voucher_id AND v.tenant_id = ${tenantId}::uuid AND v.status = 'POSTED'
            WHERE a.tenant_id = ${tenantId}::uuid AND ${coaEntCond}
              AND (COALESCE(a.is_bank_account, false) = true OR a.sub_group ILIKE '%cash%' OR a.parent_group_name ILIKE '%cash%' OR a.sub_group ILIKE '%bank%' OR a.parent_group_name ILIKE '%bank%')
            GROUP BY a.id
          )
          SELECT COUNT(*)::int AS negative_ledgers FROM bal WHERE net_dr < -0.01
        `),
        db.execute(sql`
          SELECT COUNT(*)::int AS duplicate_supp_inv
          FROM (
            SELECT v.entity_id, UPPER(TRIM(v.party_name)) AS p, UPPER(TRIM(v.supplier_invoice_no)) AS inv
            FROM vouchers v
            WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond}
              AND v.status = 'POSTED'
              AND v.voucher_type = 'PURCHASE'
              AND COALESCE(TRIM(v.supplier_invoice_no), '') <> ''
            GROUP BY 1, 2, 3
            HAVING COUNT(*) > 1
          ) d
        `),
        db.execute(sql`
          SELECT COUNT(*)::int AS msme_not_linked
          FROM party_profiles p
          WHERE p.tenant_id = ${tenantId}::uuid
            AND ${entityIds.length > 0 ? sql`(p.entity_id IS NULL OR p.entity_id = ANY(${sql.raw(`ARRAY[${entityIds.map((id) => `'${id}'::uuid`).join(",")}]`)}))` : sql`TRUE`}
            AND p.party_type IN ('VENDOR', 'BOTH')
            AND LOWER(COALESCE(TRIM(p.gst_registration_type), '')) <> 'overseas'
            AND LOWER(COALESCE(TRIM(p.country_of_residence), 'india')) IN ('', 'india')
            AND COALESCE(TRIM(p.udyam_reg_no), '') = ''
            AND LOWER(COALESCE(TRIM(p.msme_enterprise_type), 'unknown')) IN ('', 'unknown')
        `),
        computeOverdue180FifoByPan(tenantId, entityIds, vchEntCond, today),
        db.execute(sql`
          WITH grps AS (
            SELECT
              v.entity_id,
              v.voucher_type,
              CASE WHEN EXTRACT(MONTH FROM v.posting_date::date) >= 4
                   THEN EXTRACT(YEAR FROM v.posting_date::date)::int
                   ELSE EXTRACT(YEAR FROM v.posting_date::date)::int - 1 END AS fy,
              UPPER(TRIM(v.voucher_number)) AS vno,
              COUNT(*)::int AS cnt
            FROM vouchers v
            WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond}
              AND v.status = 'POSTED'
              AND v.voucher_type IN ('SALES','CREDIT_NOTE','DEBIT_NOTE')
              AND v.posting_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
              AND COALESCE(TRIM(v.voucher_number), '') <> ''
            GROUP BY 1,2,3,4
            HAVING COUNT(*) > 1
          )
          SELECT COALESCE(SUM(cnt), 0)::int AS dup_same_fy_serial FROM grps
        `),
        db.execute(sql`
          SELECT
            (
              SELECT COUNT(*)::int FROM vouchers v
              WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond}
                AND v.status = 'POSTED'
                AND COALESCE(TRIM(v.party_gstin), '') <> ''
                AND UPPER(TRIM(v.party_gstin)) !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'
            ) + (
              SELECT COUNT(*)::int FROM party_profiles p
              WHERE p.tenant_id = ${tenantId}::uuid
                AND ${entityIds.length > 0 ? sql`(p.entity_id IS NULL OR p.entity_id = ANY(${sql.raw(`ARRAY[${entityIds.map((id) => `'${id}'::uuid`).join(",")}]`)}))` : sql`TRUE`}
                AND COALESCE(TRIM(p.gstin), '') <> ''
                AND UPPER(TRIM(p.gstin)) !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'
            ) AS invalid_gstin_format
        `),
        db.execute(sql`
          SELECT COUNT(DISTINCT coa.id)::int AS legacy_gst_ledgers
          FROM chart_of_accounts coa
          JOIN journal_lines jl ON jl.account_id = coa.id AND jl.tenant_id = ${tenantId}::uuid
          JOIN vouchers v ON v.id = jl.voucher_id AND v.tenant_id = ${tenantId}::uuid AND v.status = 'POSTED' AND ${vchEntCond}
          WHERE coa.tenant_id = ${tenantId}::uuid
            AND coa.name ~* '(cgst|sgst|igst|gst pay|output|input)'
            AND coa.name NOT IN ${stdGstLedgerList}
        `),
        db.execute(sql`
          SELECT
            (SELECT COUNT(*)::int FROM vouchers v
             WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND v.status = 'POSTED'
               AND ABS(COALESCE(v.gst_amount::numeric,0) - (COALESCE(v.cgst_amount::numeric,0) + COALESCE(v.sgst_amount::numeric,0) + COALESCE(v.igst_amount::numeric,0) + COALESCE(v.cess_amount::numeric,0))) > 1.00
               AND (COALESCE(v.gst_amount::numeric,0) > 0 OR COALESCE(v.cgst_amount::numeric,0) + COALESCE(v.sgst_amount::numeric,0) + COALESCE(v.igst_amount::numeric,0) > 0)
            ) AS gst_tax_mismatch,
            (SELECT COUNT(*)::int FROM vouchers v
             WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND v.status = 'POSTED'
               AND COALESCE(v.tds_amount::numeric,0) > 0
               AND NOT EXISTS (
                 SELECT 1 FROM party_profiles p
                 WHERE p.tenant_id = ${tenantId}::uuid
                   AND lower(trim(p.name)) = lower(trim(v.party_name))
                   AND (UPPER(TRIM(COALESCE(p.pan,''))) ~ '^[A-Z]{5}[0-9]{4}[A-Z]$' OR UPPER(TRIM(COALESCE(p.gstin,''))) ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]')
               )
               AND COALESCE(UPPER(TRIM(v.party_gstin)), '') !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]'
               AND COALESCE(UPPER(TRIM(v.party_gstin)), '') !~ '^[A-Z]{5}[0-9]{4}[A-Z]$'
            ) AS tds_missing_pan,
            (SELECT COUNT(*)::int FROM vouchers v
             WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND v.status = 'POSTED'
               AND v.voucher_type = 'EXPENSE'
               AND ABS(COALESCE(v.total_amount::numeric,0)) >= 30000
               AND COALESCE(v.tds_amount::numeric,0) = 0
            ) AS tds_high_val_review,
            (SELECT COUNT(DISTINCT v.id)::int FROM vouchers v
             JOIN journal_lines jl ON jl.voucher_id = v.id AND jl.tenant_id = ${tenantId}::uuid
             JOIN chart_of_accounts coa ON coa.id = jl.account_id
             WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND v.status = 'POSTED'
               AND v.voucher_type IN ('PAYMENT','EXPENSE','PURCHASE')
               AND jl.credit::numeric > 10000
               AND (coa.sub_group ILIKE '%cash%' OR coa.parent_group_name ILIKE '%cash%' OR UPPER(TRIM(coa.name)) = 'CASH')
            ) AS itax_cash_over_10k,
            (SELECT COUNT(*)::int FROM vouchers v
             JOIN party_profiles p ON p.tenant_id = ${tenantId}::uuid AND lower(trim(p.name)) = lower(trim(v.party_name))
             WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND v.status = 'POSTED'
               AND v.voucher_type = 'PURCHASE'
               AND LOWER(COALESCE(TRIM(p.msme_enterprise_type),'')) IN ('micro','small')
               AND v.posting_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
               AND (${today}::date - v.posting_date::date) > 45
            ) AS itax_msme_45d_review
        `),
      ]);

      const vx = rowsOf(vxRes)[0] ?? {};
      const st = rowsOf(stkRes)[0] ?? {};
      const nl = rowsOf(nlRes)[0] ?? {};
      const dp = rowsOf(dupRes)[0] ?? {};
      const ms = rowsOf(msmeRes)[0] ?? {};
      const sf = rowsOf(sameFyDupRes)[0] ?? {};
      const bg = rowsOf(badGstinRes)[0] ?? {};
      const lg = rowsOf(legGstRes)[0] ?? {};
      const cm = rowsOf(complianceRes)[0] ?? {};

      const counts = {
        negative_stock: Number(st.negative_stock || 0),
        negative_ledgers: Number(nl.negative_ledgers || 0),
        missing_eway: Number(vx.missing_eway || 0),
        missing_gstin: Number(vx.missing_gstin || 0),
        missing_supplier_inv: Number(vx.missing_supp_inv || 0),
        duplicate_supplier_inv: Number(dp.duplicate_supp_inv || 0),
        dup_same_fy_serial: Number(sf.dup_same_fy_serial || 0),
        invalid_gstin_format: Number(bg.invalid_gstin_format || 0),
        legacy_gst_ledgers: Number(lg.legacy_gst_ledgers || 0),
        gst_tax_mismatch: Number(cm.gst_tax_mismatch || 0),
        tds_missing_pan: Number(cm.tds_missing_pan || 0),
        tds_high_val_review: Number(cm.tds_high_val_review || 0),
        itax_cash_over_10k: Number(cm.itax_cash_over_10k || 0),
        itax_msme_45d_review: Number(cm.itax_msme_45d_review || 0),
        doc_not_linked: Number(vx.doc_not_linked || 0),
        msme_not_linked: Number(ms.msme_not_linked || 0),
        overdue_180_fifo: fifo180Res.overdueBills.length,
        uncertain_gst: Number(vx.uncertain_gst || 0),
        missing_hsn: Number(st.missing_hsn || 0),
        optional: Number(vx.optional_vch || 0),
        cancelled: Number(vx.cancelled_vch || 0),
        post_dated: Number(vx.post_dated || 0),
        draft: Number(vx.draft_vch || 0),
      };

      return NextResponse.json({
        ok: true,
        mode: "exceptions_summary",
        counts,
        overdue180Meta: {
          totalOverdueAmount: fifo180Res.totalOverdueAmount,
          totalItcAtRisk: fifo180Res.totalItcAtRisk,
        },
        totalAlerts: Object.values(counts).reduce((a, b) => a + b, 0),
      });
    }

    // ── 6. EXCEPTIONS DETAIL (Lazy paginated 50/page for ONE category) ──
    if (mode === "exceptions_detail") {
      const category = (url.searchParams.get("category") || "negative_stock").trim().toLowerCase();
      const viewMode = (url.searchParams.get("view") || "voucher").trim().toLowerCase() === "party" ? "party" : "voucher";
      const vchTypeFilter = (url.searchParams.get("vchType") || "ALL").trim().toUpperCase();
      const vchTypeCond =
        vchTypeFilter && vchTypeFilter !== "ALL"
          ? sql`v.voucher_type = ${vchTypeFilter}`
          : sql`TRUE`;
      const searchPat = search ? `%${search}%` : "";
      const rowLimit = exportCsv ? 100000 : pageSize;
      const rowOffset = exportCsv ? 0 : offset;

      if (category === "negative_stock") {
        const groupByRaw = (url.searchParams.get("stockGroupBy") || "hsn4").trim().toLowerCase();
        const stockGroupBy: "category" | "hsn2" | "hsn4" | "hsn6" | "hsn8" =
          groupByRaw === "category" || groupByRaw === "hsn2" || groupByRaw === "hsn4" || groupByRaw === "hsn6" || groupByRaw === "hsn8"
            ? groupByRaw
            : "hsn4";
        const groupExpr =
          stockGroupBy === "category"
            ? sql`COALESCE(NULLIF(TRIM(i.stock_category_name),''), NULLIF(TRIM(i.stock_group_name),''), 'Uncategorized')`
            : stockGroupBy === "hsn2"
              ? sql`COALESCE(NULLIF(LEFT(REGEXP_REPLACE(COALESCE(i.hsn_code,''), '[^0-9]', '', 'g'), 2), ''), 'NO_HSN')`
              : stockGroupBy === "hsn6"
                ? sql`COALESCE(NULLIF(LEFT(REGEXP_REPLACE(COALESCE(i.hsn_code,''), '[^0-9]', '', 'g'), 6), ''), 'NO_HSN')`
                : stockGroupBy === "hsn8"
                  ? sql`COALESCE(NULLIF(LEFT(REGEXP_REPLACE(COALESCE(i.hsn_code,''), '[^0-9]', '', 'g'), 8), ''), 'NO_HSN')`
                  : sql`COALESCE(NULLIF(LEFT(REGEXP_REPLACE(COALESCE(i.hsn_code,''), '[^0-9]', '', 'g'), 4), ''), 'NO_HSN')`;
        const catFilter = (url.searchParams.get("stockCat") || "ALL").trim();
        const catCond = catFilter && catFilter !== "ALL" ? sql`${groupExpr} = ${catFilter}` : sql`TRUE`;
        const sCond = search
          ? sql`(i.name ILIKE ${searchPat} OR i.sku ILIKE ${searchPat} OR i.hsn_code ILIKE ${searchPat} OR i.stock_category_name ILIKE ${searchPat} OR i.stock_group_name ILIKE ${searchPat})`
          : sql`TRUE`;
        const altCte = sql`
          WITH alt_mov AS (
            SELECT
              im.item_id,
              COALESCE(SUM(CASE
                WHEN UPPER(im.movement_type) IN ('INWARD','TRANSFER_IN') THEN ABS(COALESCE(im.alt_qty::numeric, 0))
                WHEN UPPER(im.movement_type) IN ('OUTWARD','TRANSFER_OUT') THEN -ABS(COALESCE(im.alt_qty::numeric, 0))
                WHEN UPPER(im.movement_type) = 'PHYSICAL_ADJUST' THEN COALESCE(im.alt_qty::numeric, 0)
                ELSE 0
              END), 0)::numeric AS net_alt_qty,
              MAX(NULLIF(TRIM(im.alt_unit_code), '')) AS mov_alt_unit,
              COUNT(*) FILTER (WHERE ABS(COALESCE(im.alt_qty::numeric, 0)) > 0)::int AS has_alt_mov
            FROM inventory_movements im
            WHERE im.tenant_id = ${tenantId}::uuid
            GROUP BY im.item_id
          ),
          grp_pool AS (
            SELECT
              ${groupExpr} AS gk,
              COALESCE(SUM(CASE WHEN i.qty_on_hand::numeric > 0 THEN i.qty_on_hand::numeric ELSE 0 END), 0)::float8 AS grp_pos_qty,
              COALESCE(SUM(CASE WHEN i.qty_on_hand::numeric < 0 THEN i.qty_on_hand::numeric ELSE 0 END), 0)::float8 AS grp_neg_qty,
              COALESCE(SUM(i.qty_on_hand::numeric), 0)::float8 AS grp_net_qty
            FROM inventory_items i
            WHERE i.tenant_id = ${tenantId}::uuid AND ${itemEntCond}
            GROUP BY 1
          )
        `;
        const negWhere = sql`(i.qty_on_hand::numeric < -0.0001 OR (COALESCE(am.has_alt_mov, 0) > 0 AND am.net_alt_qty < -0.0001))`;
        const [cntRes, catRes, listRes] = await Promise.all([
          db.execute(sql`
            ${altCte}
            SELECT COUNT(*)::int AS cnt
            FROM inventory_items i
            LEFT JOIN alt_mov am ON am.item_id = i.id
            WHERE i.tenant_id = ${tenantId}::uuid AND ${itemEntCond} AND ${negWhere} AND ${catCond} AND ${sCond}
          `),
          db.execute(sql`
            ${altCte}
            SELECT ${groupExpr} AS cat_name, COUNT(*)::int AS cnt
            FROM inventory_items i
            LEFT JOIN alt_mov am ON am.item_id = i.id
            WHERE i.tenant_id = ${tenantId}::uuid AND ${itemEntCond} AND ${negWhere}
            GROUP BY 1
            ORDER BY cnt DESC, cat_name ASC
            LIMIT 120
          `),
          db.execute(sql`
            ${altCte}
            SELECT
              i.id, i.name, i.sku, COALESCE(i.hsn_code, '') AS hsn_code, i.gst_rate::float8 AS gst_rate,
              COALESCE(NULLIF(TRIM(i.unit),''), 'NOS') AS unit,
              ${groupExpr} AS group_key,
              COALESCE(NULLIF(TRIM(i.stock_category_name),''), NULLIF(TRIM(i.stock_group_name),''), 'Uncategorized') AS category_name,
              COALESCE(i.stock_group_name, '') AS stock_group_name,
              COALESCE(gp.grp_pos_qty, 0)::float8 AS grp_pos_qty,
              COALESCE(gp.grp_neg_qty, 0)::float8 AS grp_neg_qty,
              COALESCE(gp.grp_net_qty, 0)::float8 AS grp_net_qty,
              COALESCE(i.qty_on_hand::numeric, 0)::float8 AS main_qty,
              COALESCE(i.avg_cost::numeric, 0)::float8 AS item_avg_cost,
              COALESCE(i.conversion_numerator::numeric, 1)::float8 AS conv_num,
              COALESCE(i.conversion_denominator::numeric, 1)::float8 AS conv_den,
              COALESCE(am.net_alt_qty, 0)::float8 AS mov_alt_qty,
              COALESCE(am.has_alt_mov, 0)::int AS has_alt_mov,
              COALESCE(NULLIF(TRIM(am.mov_alt_unit),''), NULLIF(TRIM(um_alt.code),''), '') AS alt_unit,
              COALESCE(e.company_code, '') AS entity_code,
              sls.avg_sell_rate,
              sls.last_sell_rate,
              sls.last_sell_date,
              pur.avg_pur_rate,
              pur.last_pur_rate,
              pur.last_pur_date
            FROM inventory_items i
            LEFT JOIN alt_mov am ON am.item_id = i.id
            LEFT JOIN grp_pool gp ON gp.gk = ${groupExpr}
            LEFT JOIN unit_masters um_alt ON um_alt.id = i.additional_unit_id
            LEFT JOIN entities e ON e.id = i.entity_id
            LEFT JOIN LATERAL (
              SELECT
                CASE WHEN SUM(ABS(vil.qty::numeric)) > 0
                     THEN (SUM(ABS(vil.taxable_amount::numeric)) / SUM(ABS(vil.qty::numeric)))::float8
                     ELSE NULL END AS avg_sell_rate,
                (ARRAY_AGG(vil.rate::float8 ORDER BY v.posting_date DESC, vil.created_at DESC) FILTER (WHERE vil.rate::numeric > 0))[1] AS last_sell_rate,
                MAX(v.posting_date) AS last_sell_date
              FROM voucher_inventory_lines vil
              JOIN vouchers v ON v.id = vil.voucher_id
              WHERE vil.tenant_id = ${tenantId}::uuid
                AND vil.item_id = i.id
                AND v.status = 'POSTED'
                AND v.voucher_type = 'SALES'
            ) sls ON true
            LEFT JOIN LATERAL (
              SELECT
                CASE WHEN SUM(ABS(vil.qty::numeric)) > 0
                     THEN (SUM(ABS(vil.taxable_amount::numeric)) / SUM(ABS(vil.qty::numeric)))::float8
                     ELSE NULL END AS avg_pur_rate,
                (ARRAY_AGG(vil.rate::float8 ORDER BY v.posting_date DESC, vil.created_at DESC) FILTER (WHERE vil.rate::numeric > 0))[1] AS last_pur_rate,
                MAX(v.posting_date) AS last_pur_date
              FROM voucher_inventory_lines vil
              JOIN vouchers v ON v.id = vil.voucher_id
              WHERE vil.tenant_id = ${tenantId}::uuid
                AND vil.item_id = i.id
                AND v.status = 'POSTED'
                AND v.voucher_type = 'PURCHASE'
            ) pur ON true
            WHERE i.tenant_id = ${tenantId}::uuid AND ${itemEntCond} AND ${negWhere} AND ${catCond} AND ${sCond}
            ORDER BY group_key ASC, main_qty ASC, i.name ASC
            LIMIT ${rowLimit} OFFSET ${rowOffset}
          `),
        ]);
        const items = rowsOf(listRes).map((r) => {
          const mainQty = Number(r.main_qty || 0);
          const hasAltMov = Number(r.has_alt_mov || 0) > 0;
          const convNum = Number(r.conv_num || 1);
          const convDen = Number(r.conv_den || 1) || 1;
          const altUnit = String(r.alt_unit || "");
          const altQty = hasAltMov
            ? Number(r.mov_alt_qty || 0)
            : altUnit && convNum > 0
              ? Number((mainQty * (convNum / convDen)).toFixed(4))
              : null;
          const avgCost = Number(r.item_avg_cost || 0) > 0 ? Number(r.item_avg_cost) : Number(r.avg_pur_rate || 0);
          const lastPurchaseCost = r.last_pur_rate !== null && r.last_pur_rate !== undefined ? Number(r.last_pur_rate) : 0;
          const avgSellingPrice = r.avg_sell_rate !== null && r.avg_sell_rate !== undefined ? Number(r.avg_sell_rate) : 0;
          const lastSellingPrice = r.last_sell_rate !== null && r.last_sell_rate !== undefined ? Number(r.last_sell_rate) : 0;
          return {
            id: String(r.id),
            kind: "ITEM",
            title: String(r.name || ""),
            subText: `${String(r.group_key || "")}${r.hsn_code ? ` • HSN ${String(r.hsn_code)}` : ""}`,
            entityCode: String(r.entity_code || ""),
            date: String(r.last_sell_date || r.last_pur_date || ""),
            metric: `${mainQty.toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${String(r.unit || "")}`,
            amount: mainQty,
            stockDetail: {
              groupKey: String(r.group_key || "NO_HSN"),
              groupPositiveQty: Number(r.grp_pos_qty || 0),
              groupNegativeQty: Number(r.grp_neg_qty || 0),
              groupNetQty: Number(r.grp_net_qty || 0),
              hsnCode: String(r.hsn_code || ""),
              categoryName: String(r.category_name || "Uncategorized"),
              stockGroupName: String(r.stock_group_name || ""),
              mainQty,
              unit: String(r.unit || "NOS"),
              altQty,
              altUnit,
              avgSellingPrice: Number(avgSellingPrice.toFixed(2)),
              lastSellingPrice: Number(lastSellingPrice.toFixed(2)),
              avgCost: Number(avgCost.toFixed(2)),
              lastPurchaseCost: Number(lastPurchaseCost.toFixed(2)),
              lastSellDate: String(r.last_sell_date || ""),
              lastPurDate: String(r.last_pur_date || ""),
            },
          };
        });
        if (exportCsv) {
          return csvResponse(
            `Exception_negative_stock_${stockGroupBy}_${today}.csv`,
            ["Group Key", "HSN", "Category", "Item Name", "Entity", "Main Qty", "Unit", "Alt Qty", "Alt Unit", "Pos Pool Same Group", "Net Group Qty", "Avg Selling Price", "Last Selling Price", "Avg Cost", "Last Purchase Cost"],
            items.map((x) => [
              x.stockDetail.groupKey,
              x.stockDetail.hsnCode,
              x.stockDetail.categoryName,
              x.title,
              x.entityCode,
              x.stockDetail.mainQty.toFixed(3),
              x.stockDetail.unit,
              x.stockDetail.altQty !== null ? x.stockDetail.altQty.toFixed(3) : "",
              x.stockDetail.altUnit,
              x.stockDetail.groupPositiveQty.toFixed(3),
              x.stockDetail.groupNetQty.toFixed(3),
              x.stockDetail.avgSellingPrice.toFixed(2),
              x.stockDetail.lastSellingPrice.toFixed(2),
              x.stockDetail.avgCost.toFixed(2),
              x.stockDetail.lastPurchaseCost.toFixed(2),
            ])
          );
        }
        return NextResponse.json({
          ok: true,
          category,
          stockGroupBy,
          page,
          pageSize,
          totalCount: Number(rowsOf(cntRes)[0]?.cnt || 0),
          stockCategories: rowsOf(catRes).map((c) => ({ name: String(c.cat_name || "Uncategorized"), count: Number(c.cnt || 0) })),
          rows: items,
        });
      }

      if (category === "missing_hsn") {
        const cond = sql`COALESCE(i.hsn_code,'') = '' AND i.gst_rate::numeric > 0`;
        const sCond = search
          ? sql`(i.name ILIKE ${searchPat} OR i.sku ILIKE ${searchPat} OR i.hsn_code ILIKE ${searchPat})`
          : sql`TRUE`;
        const [cntRes, listRes] = await Promise.all([
          db.execute(sql`SELECT COUNT(*)::int AS cnt FROM inventory_items i WHERE i.tenant_id = ${tenantId}::uuid AND ${itemEntCond} AND ${cond} AND ${sCond}`),
          db.execute(sql`
            SELECT i.id, i.name, i.sku, i.hsn_code, i.gst_rate, i.unit, i.qty_on_hand::numeric AS qty,
                   e.company_code AS entity_code
            FROM inventory_items i
            LEFT JOIN entities e ON e.id = i.entity_id
            WHERE i.tenant_id = ${tenantId}::uuid AND ${itemEntCond} AND ${cond} AND ${sCond}
            ORDER BY i.name ASC
            LIMIT ${rowLimit} OFFSET ${rowOffset}
          `),
        ]);
        const items = rowsOf(listRes).map((r) => ({
          id: String(r.id),
          kind: "ITEM",
          title: String(r.name || ""),
          subText: `${String(r.sku || "")}${r.hsn_code ? ` • HSN ${String(r.hsn_code)}` : " • No HSN"} • GST ${Number(r.gst_rate || 0)}%`,
          entityCode: String(r.entity_code || ""),
          date: "",
          metric: `${Number(r.qty || 0).toLocaleString("en-IN")} ${String(r.unit || "")}`,
          amount: Number(r.qty || 0),
        }));
        if (exportCsv) {
          return csvResponse(
            `Exception_${category}_${today}.csv`,
            ["Item Name", "Details", "Entity", "Metric"],
            items.map((x) => [x.title, x.subText, x.entityCode, x.metric])
          );
        }
        return NextResponse.json({ ok: true, category, page, pageSize, totalCount: Number(rowsOf(cntRes)[0]?.cnt || 0), rows: items });
      }

      if (category === "negative_ledgers") {
        const sCond = search
          ? sql`(b.name ILIKE ${searchPat} OR b.parent_group_name ILIKE ${searchPat})`
          : sql`TRUE`;
        const cte = sql`
          WITH b AS (
            SELECT a.id, a.name,
                   COALESCE(NULLIF(a.parent_group_name,''), a.sub_group, a.account_group) AS parent_group_name,
                   e.company_code AS entity_code,
                   (${signedOpeningExpr("a")} + COALESCE(SUM(CASE WHEN v.id IS NOT NULL THEN jl.debit::numeric - jl.credit::numeric ELSE 0 END), 0))::numeric AS net_dr
            FROM chart_of_accounts a
            LEFT JOIN entities e ON e.id = a.entity_id
            LEFT JOIN journal_lines jl ON jl.account_id = a.id AND jl.tenant_id = ${tenantId}::uuid
            LEFT JOIN vouchers v ON v.id = jl.voucher_id AND v.tenant_id = ${tenantId}::uuid AND v.status = 'POSTED'
            WHERE a.tenant_id = ${tenantId}::uuid AND ${coaEntCond}
              AND (COALESCE(a.is_bank_account, false) = true OR a.sub_group ILIKE '%cash%' OR a.parent_group_name ILIKE '%cash%' OR a.sub_group ILIKE '%bank%' OR a.parent_group_name ILIKE '%bank%')
            GROUP BY a.id, e.company_code
          )
        `;
        const [cntRes, listRes] = await Promise.all([
          db.execute(sql`${cte} SELECT COUNT(*)::int AS cnt FROM b WHERE b.net_dr < -0.01 AND ${sCond}`),
          db.execute(sql`${cte} SELECT * FROM b WHERE b.net_dr < -0.01 AND ${sCond} ORDER BY b.net_dr ASC LIMIT ${rowLimit} OFFSET ${rowOffset}`),
        ]);
        const items = rowsOf(listRes).map((r) => ({
          id: String(r.id),
          kind: "LEDGER",
          title: String(r.name || ""),
          subText: String(r.parent_group_name || ""),
          entityCode: String(r.entity_code || ""),
          date: "",
          metric: `Cr ₹${Math.abs(Number(r.net_dr || 0)).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          amount: Number(r.net_dr || 0),
        }));
        if (exportCsv) {
          return csvResponse(
            `Exception_negative_ledgers_${today}.csv`,
            ["Ledger Name", "Group", "Entity", "Closing Balance"],
            items.map((x) => [x.title, x.subText, x.entityCode, x.metric])
          );
        }
        return NextResponse.json({ ok: true, category, page, pageSize, totalCount: Number(rowsOf(cntRes)[0]?.cnt || 0), rows: items });
      }

      if (category === "duplicate_supplier_inv") {
        const sCond = search
          ? sql`(d.party ILIKE ${searchPat} OR d.inv ILIKE ${searchPat})`
          : sql`TRUE`;
        const cte = sql`
          WITH d AS (
            SELECT
              v.entity_id,
              e.company_code AS entity_code,
              MAX(v.id::text) AS sample_id,
              UPPER(TRIM(v.party_name)) AS party,
              UPPER(TRIM(v.supplier_invoice_no)) AS inv,
              COUNT(*)::int AS dup_cnt,
              COALESCE(SUM(v.total_amount::numeric), 0)::numeric AS sum_amt,
              MAX(v.posting_date) AS latest_date
            FROM vouchers v
            LEFT JOIN entities e ON e.id = v.entity_id
            WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond}
              AND v.status = 'POSTED'
              AND v.voucher_type = 'PURCHASE'
              AND COALESCE(TRIM(v.supplier_invoice_no), '') <> ''
            GROUP BY v.entity_id, e.company_code, UPPER(TRIM(v.party_name)), UPPER(TRIM(v.supplier_invoice_no))
            HAVING COUNT(*) > 1
          )
        `;
        const [cntRes, listRes] = await Promise.all([
          db.execute(sql`${cte} SELECT COUNT(*)::int AS cnt FROM d WHERE ${sCond}`),
          db.execute(sql`${cte} SELECT * FROM d WHERE ${sCond} ORDER BY d.latest_date DESC, d.dup_cnt DESC LIMIT ${rowLimit} OFFSET ${rowOffset}`),
        ]);
        const items = rowsOf(listRes).map((r) => ({
          id: String(r.sample_id || ""),
          kind: "VOUCHER",
          title: `${String(r.party || "")} — Inv ${String(r.inv || "")}`,
          subText: `${Number(r.dup_cnt || 0)} duplicate purchase entries`,
          entityCode: String(r.entity_code || ""),
          date: String(r.latest_date || ""),
          metric: `₹${Math.abs(Number(r.sum_amt || 0)).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          amount: Number(r.sum_amt || 0),
        }));
        if (exportCsv) {
          return csvResponse(
            `Exception_duplicate_supplier_inv_${today}.csv`,
            ["Party & Invoice", "Count", "Entity", "Latest Date", "Combined Amount"],
            items.map((x) => [x.title, x.subText, x.entityCode, x.date, x.metric])
          );
        }
        return NextResponse.json({ ok: true, category, page, pageSize, totalCount: Number(rowsOf(cntRes)[0]?.cnt || 0), rows: items });
      }

      if (category === "overdue_180_fifo") {
        const fifoRes = await computeOverdue180FifoByPan(tenantId, entityIds, vchEntCond, today);
        const sLower = search.trim().toLowerCase();
        const filtered = sLower
          ? fifoRes.overdueBills.filter(
              (b) =>
                b.partyName.toLowerCase().includes(sLower) ||
                b.partyGstin.toLowerCase().includes(sLower) ||
                b.panKey.toLowerCase().includes(sLower) ||
                b.voucherNumber.toLowerCase().includes(sLower) ||
                b.supplierInvoiceNo.toLowerCase().includes(sLower) ||
                b.companyCode.toLowerCase().includes(sLower)
            )
          : fifoRes.overdueBills;
        const paged = filtered.slice(rowOffset, rowOffset + rowLimit);
        const items = paged.map((b) => ({
          id: b.voucherId,
          kind: "VOUCHER",
          title: b.partyName || b.voucherNumber,
          subText: `${b.panKey.startsWith("PAN:") ? `${b.panKey} • ` : ""}${b.partyGstin ? `${b.partyGstin} • ` : ""}Vch ${b.voucherNumber}${b.supplierInvoiceNo ? ` • Bill ${b.supplierInvoiceNo}` : ""} • Age ${b.daysOld}d (+${b.daysOverdue180}d past 180d) • Bill ₹${b.billAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })} • Paid FIFO ₹${b.paidFifo.toLocaleString("en-IN", { minimumFractionDigits: 2 })} • Rule 37 ITC Risk ₹${b.itcAtRisk.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`,
          entityCode: b.companyCode,
          date: b.effectiveBillDate,
          metric: `Unpaid ₹${b.unpaidFifo.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (ITC ₹${b.itcAtRisk.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`,
          amount: b.unpaidFifo,
        }));
        if (exportCsv) {
          return csvResponse(
            `Exception_overdue_180_fifo_${today}.csv`,
            ["Party Name", "PAN Key", "GSTIN", "Subsidiary", "Voucher No", "Supplier Inv No", "Bill Date", "Age (Days)", "Days >180", "Bill Amount", "Paid FIFO", "Unpaid FIFO", "GST Amount", "Rule 37 ITC Risk"],
            filtered.map((b) => [
              b.partyName,
              b.panKey,
              b.partyGstin,
              b.companyCode,
              b.voucherNumber,
              b.supplierInvoiceNo,
              b.effectiveBillDate,
              String(b.daysOld),
              String(b.daysOverdue180),
              b.billAmount.toFixed(2),
              b.paidFifo.toFixed(2),
              b.unpaidFifo.toFixed(2),
              b.gstAmount.toFixed(2),
              b.itcAtRisk.toFixed(2),
            ])
          );
        }
        return NextResponse.json({
          ok: true,
          category,
          page,
          pageSize,
          totalCount: filtered.length,
          totalOverdueAmount: fifoRes.totalOverdueAmount,
          totalItcAtRisk: fifoRes.totalItcAtRisk,
          rows: items,
        });
      }

      if (category === "dup_same_fy_serial") {
        const sCond = search
          ? sql`(v.party_name ILIKE ${searchPat} OR v.voucher_number ILIKE ${searchPat} OR v.voucher_type ILIKE ${searchPat} OR e.company_code ILIKE ${searchPat})`
          : sql`TRUE`;
        const cte = sql`
          WITH grps AS (
            SELECT
              v.entity_id,
              v.voucher_type,
              CASE WHEN EXTRACT(MONTH FROM v.posting_date::date) >= 4
                   THEN EXTRACT(YEAR FROM v.posting_date::date)::int
                   ELSE EXTRACT(YEAR FROM v.posting_date::date)::int - 1 END AS fy,
              UPPER(TRIM(v.voucher_number)) AS vno,
              COUNT(*)::int AS grp_cnt
            FROM vouchers v
            WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond}
              AND v.status = 'POSTED'
              AND v.voucher_type IN ('SALES','CREDIT_NOTE','DEBIT_NOTE')
              AND v.posting_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
              AND COALESCE(TRIM(v.voucher_number), '') <> ''
            GROUP BY 1,2,3,4
            HAVING COUNT(*) > 1
          )
        `;
        const [cntRes, listRes] = await Promise.all([
          db.execute(sql`
            ${cte}
            SELECT COUNT(*)::int AS cnt
            FROM vouchers v
            JOIN grps g
              ON g.entity_id = v.entity_id
             AND g.voucher_type = v.voucher_type
             AND g.vno = UPPER(TRIM(v.voucher_number))
             AND g.fy = (CASE WHEN EXTRACT(MONTH FROM v.posting_date::date) >= 4 THEN EXTRACT(YEAR FROM v.posting_date::date)::int ELSE EXTRACT(YEAR FROM v.posting_date::date)::int - 1 END)
            LEFT JOIN entities e ON e.id = v.entity_id
            WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond}
              AND v.status = 'POSTED'
              AND v.posting_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
              AND ${sCond}
          `),
          db.execute(sql`
            ${cte}
            SELECT
              v.id, v.voucher_number, v.voucher_type, v.posting_date, v.party_name,
              ABS(COALESCE(v.total_amount::numeric, 0))::float8 AS total_amount,
              COALESCE(e.company_code, '') AS entity_code,
              g.fy, g.grp_cnt
            FROM vouchers v
            JOIN grps g
              ON g.entity_id = v.entity_id
             AND g.voucher_type = v.voucher_type
             AND g.vno = UPPER(TRIM(v.voucher_number))
             AND g.fy = (CASE WHEN EXTRACT(MONTH FROM v.posting_date::date) >= 4 THEN EXTRACT(YEAR FROM v.posting_date::date)::int ELSE EXTRACT(YEAR FROM v.posting_date::date)::int - 1 END)
            LEFT JOIN entities e ON e.id = v.entity_id
            WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond}
              AND v.status = 'POSTED'
              AND v.posting_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
              AND ${sCond}
            ORDER BY g.fy DESC, e.company_code ASC, v.voucher_type ASC, UPPER(TRIM(v.voucher_number)) ASC, v.posting_date ASC
            LIMIT ${rowLimit} OFFSET ${rowOffset}
          `),
        ]);
        const items = rowsOf(listRes).map((r) => ({
          id: String(r.id),
          kind: "VOUCHER",
          title: `${String(r.voucher_type)} ${String(r.voucher_number)} (${String(r.party_name || "Party")})`,
          subText: `FY ${String(r.fy)}-${String(Number(r.fy) + 1).slice(-2)} • ${String(r.grp_cnt)} POSTED vouchers share this exact serial no. — open to verify / renumber / cancel`,
          entityCode: String(r.entity_code || ""),
          date: String(r.posting_date || ""),
          metric: `₹${Number(r.total_amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          amount: Number(r.total_amount || 0),
        }));
        if (exportCsv) {
          return csvResponse(
            `Exception_dup_same_fy_serial_${today}.csv`,
            ["Voucher", "Details", "Entity", "Date", "Amount"],
            items.map((x) => [x.title, x.subText, x.entityCode, x.date, x.metric])
          );
        }
        return NextResponse.json({ ok: true, category, page, pageSize, totalCount: Number(rowsOf(cntRes)[0]?.cnt || 0), rows: items });
      }

      if (category === "invalid_gstin_format") {
        const pEntCond =
          entityIds.length > 0
            ? sql`(p.entity_id IS NULL OR p.entity_id = ANY(${sql.raw(`ARRAY[${entityIds.map((id) => `'${id}'::uuid`).join(",")}]`)}))`
            : sql`TRUE`;
        const unionSql = sql`
          WITH bad AS (
            SELECT
              p.id::text AS id,
              'PARTY'::text AS kind,
              p.name AS title,
              UPPER(TRIM(p.gstin)) AS bad_gstin,
              'Party Master'::text AS src_label,
              COALESCE(e.company_code, '') AS entity_code,
              ''::text AS dt,
              0::float8 AS amt
            FROM party_profiles p
            LEFT JOIN entities e ON e.id = p.entity_id
            WHERE p.tenant_id = ${tenantId}::uuid AND ${pEntCond}
              AND COALESCE(TRIM(p.gstin), '') <> ''
              AND UPPER(TRIM(p.gstin)) !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'
            UNION ALL
            SELECT
              v.id::text AS id,
              'VOUCHER'::text AS kind,
              COALESCE(NULLIF(TRIM(v.party_name), ''), v.voucher_number) AS title,
              UPPER(TRIM(v.party_gstin)) AS bad_gstin,
              (v.voucher_type || ' ' || v.voucher_number) AS src_label,
              COALESCE(e.company_code, '') AS entity_code,
              v.posting_date AS dt,
              ABS(COALESCE(v.total_amount::numeric, 0))::float8 AS amt
            FROM vouchers v
            LEFT JOIN entities e ON e.id = v.entity_id
            WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond}
              AND v.status = 'POSTED'
              AND COALESCE(TRIM(v.party_gstin), '') <> ''
              AND UPPER(TRIM(v.party_gstin)) !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'
          )
        `;
        const sCond = search
          ? sql`(title ILIKE ${searchPat} OR bad_gstin ILIKE ${searchPat} OR src_label ILIKE ${searchPat} OR entity_code ILIKE ${searchPat})`
          : sql`TRUE`;
        const [cntRes, listRes] = await Promise.all([
          db.execute(sql`${unionSql} SELECT COUNT(*)::int AS cnt FROM bad WHERE ${sCond}`),
          db.execute(sql`${unionSql} SELECT * FROM bad WHERE ${sCond} ORDER BY kind ASC, bad_gstin ASC, dt DESC LIMIT ${rowLimit} OFFSET ${rowOffset}`),
        ]);
        const items = rowsOf(listRes).map((r) => {
          const g = String(r.bad_gstin || "");
          const diag =
            /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(g)
              ? "10-char PAN saved in GSTIN field"
              : g.length !== 15
                ? `Wrong length (${g.length} chars — must be 15)`
                : "Invalid 15-char GSTIN structure/checksum";
          return {
            id: String(r.id),
            kind: String(r.kind) === "PARTY" ? "PARTY" : "VOUCHER",
            title: String(r.title || ""),
            subText: `${String(r.src_label)} • Invalid GSTIN: "${g}" (${diag}) — click to verify & fix`,
            entityCode: String(r.entity_code || ""),
            date: String(r.dt || ""),
            metric: String(r.kind) === "PARTY" ? "Master Error" : `₹${Number(r.amt || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
            amount: Number(r.amt || 0),
          };
        });
        if (exportCsv) {
          return csvResponse(
            `Exception_invalid_gstin_format_${today}.csv`,
            ["Type", "Name / Party", "Issue Details", "Entity", "Date", "Amount / Tag"],
            items.map((x) => [x.kind, x.title, x.subText, x.entityCode, x.date, x.metric])
          );
        }
        return NextResponse.json({ ok: true, category, page, pageSize, totalCount: Number(rowsOf(cntRes)[0]?.cnt || 0), rows: items });
      }

      if (category === "legacy_gst_ledgers") {
        const stdGstLedgerList = sql`('Liability Ledger CGST 2.5%','Liability Ledger SGST 2.5%','Liability Ledger IGST 5%','Liability Ledger CGST 6%','Liability Ledger SGST 6%','Liability Ledger IGST 12%','Liability Ledger CGST 9%','Liability Ledger SGST 9%','Liability Ledger IGST 18%','Liability Ledger CGST 14%','Liability Ledger SGST 14%','Liability Ledger IGST 28%','Liability Ledger CGST 20%','Liability Ledger SGST 20%','Liability Ledger IGST 40%','Credit Ledger CGST 2.5%','Credit Ledger SGST 2.5%','Credit Ledger IGST 5%','Credit Ledger CGST 6%','Credit Ledger SGST 6%','Credit Ledger IGST 12%','Credit Ledger CGST 9%','Credit Ledger SGST 9%','Credit Ledger IGST 18%','Credit Ledger CGST 14%','Credit Ledger SGST 14%','Credit Ledger IGST 28%','Credit Ledger CGST 20%','Credit Ledger SGST 20%','Credit Ledger IGST 40%')`;
        const sCond = search
          ? sql`(coa.name ILIKE ${searchPat} OR COALESCE(e.company_code,'') ILIKE ${searchPat})`
          : sql`TRUE`;
        const [cntRes, listRes] = await Promise.all([
          db.execute(sql`
            SELECT COUNT(DISTINCT coa.id)::int AS cnt
            FROM chart_of_accounts coa
            JOIN journal_lines jl ON jl.account_id = coa.id AND jl.tenant_id = ${tenantId}::uuid
            JOIN vouchers v ON v.id = jl.voucher_id AND v.tenant_id = ${tenantId}::uuid AND v.status = 'POSTED' AND ${vchEntCond}
            LEFT JOIN entities e ON e.id = coa.entity_id
            WHERE coa.tenant_id = ${tenantId}::uuid
              AND coa.name ~* '(cgst|sgst|igst|gst pay|output|input)'
              AND coa.name NOT IN ${stdGstLedgerList}
              AND ${sCond}
          `),
          db.execute(sql`
            SELECT
              coa.id,
              coa.name,
              COALESCE(coa.parent_group_name, '') AS pgrp,
              COALESCE(e.company_code, '') AS entity_code,
              COUNT(jl.id)::int AS line_cnt,
              COALESCE(SUM(jl.debit::numeric - jl.credit::numeric), 0)::float8 AS net_dr,
              MAX(v.posting_date) AS last_dt
            FROM chart_of_accounts coa
            JOIN journal_lines jl ON jl.account_id = coa.id AND jl.tenant_id = ${tenantId}::uuid
            JOIN vouchers v ON v.id = jl.voucher_id AND v.tenant_id = ${tenantId}::uuid AND v.status = 'POSTED' AND ${vchEntCond}
            LEFT JOIN entities e ON e.id = coa.entity_id
            WHERE coa.tenant_id = ${tenantId}::uuid
              AND coa.name ~* '(cgst|sgst|igst|gst pay|output|input)'
              AND coa.name NOT IN ${stdGstLedgerList}
              AND ${sCond}
            GROUP BY coa.id, coa.name, coa.parent_group_name, e.company_code
            ORDER BY line_cnt DESC, coa.name ASC
            LIMIT ${rowLimit} OFFSET ${rowOffset}
          `),
        ]);
        const items = rowsOf(listRes).map((r) => {
          const net = Number(r.net_dr || 0);
          return {
            id: String(r.id),
            kind: "LEDGER",
            title: String(r.name || ""),
            subText: `Legacy GST ledger (${String(r.pgrp || "Duties & Taxes")}) • ${Number(r.line_cnt || 0)} posted line(s) — click to inspect ledger & standardize to Liability/Credit Ledger {Head} {Rate}%`,
            entityCode: String(r.entity_code || ""),
            date: String(r.last_dt || ""),
            metric: `₹${Math.abs(net).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${net >= 0 ? "Dr" : "Cr"}`,
            amount: net,
          };
        });
        if (exportCsv) {
          return csvResponse(
            `Exception_legacy_gst_ledgers_${today}.csv`,
            ["Ledger Name", "Details", "Entity", "Last Posting Date", "Net Balance"],
            items.map((x) => [x.title, x.subText, x.entityCode, x.date, x.metric])
          );
        }
        return NextResponse.json({ ok: true, category, page, pageSize, totalCount: Number(rowsOf(cntRes)[0]?.cnt || 0), rows: items });
      }

      if (category === "msme_not_linked") {
        const pEntCond =
          entityIds.length > 0
            ? sql`(p.entity_id IS NULL OR p.entity_id = ANY(${sql.raw(`ARRAY[${entityIds.map((id) => `'${id}'::uuid`).join(",")}]`)}))`
            : sql`TRUE`;
        const sCond = search
          ? sql`(p.name ILIKE ${searchPat} OR p.gstin ILIKE ${searchPat} OR p.pan ILIKE ${searchPat} OR p.phone ILIKE ${searchPat} OR p.email ILIKE ${searchPat})`
          : sql`TRUE`;
        const [cntRes, listRes] = await Promise.all([
          db.execute(sql`
            SELECT COUNT(*)::int AS cnt
            FROM party_profiles p
            WHERE p.tenant_id = ${tenantId}::uuid AND ${pEntCond}
              AND p.party_type IN ('VENDOR', 'BOTH')
              AND LOWER(COALESCE(TRIM(p.gst_registration_type), '')) <> 'overseas'
              AND LOWER(COALESCE(TRIM(p.country_of_residence), 'india')) IN ('', 'india')
              AND COALESCE(TRIM(p.udyam_reg_no), '') = ''
              AND LOWER(COALESCE(TRIM(p.msme_enterprise_type), 'unknown')) IN ('', 'unknown')
              AND ${sCond}
          `),
          db.execute(sql`
            SELECT
              p.id,
              p.name,
              p.party_type,
              p.gstin,
              p.pan,
              p.phone,
              p.email,
              p.payment_terms_days,
              COALESCE(e.company_code, '') AS entity_code,
              COALESCE(vs.vch_cnt, 0)::int AS pur_cnt,
              COALESCE(vs.sum_amt, 0)::numeric(18,2) AS pur_amt,
              COALESCE(vs.last_dt, '') AS last_dt
            FROM party_profiles p
            LEFT JOIN entities e ON e.id = p.entity_id
            LEFT JOIN LATERAL (
              SELECT COUNT(*)::int AS vch_cnt, SUM(ABS(v.total_amount::numeric)) AS sum_amt, MAX(v.posting_date) AS last_dt
              FROM vouchers v
              WHERE v.tenant_id = ${tenantId}::uuid
                AND v.status = 'POSTED'
                AND v.voucher_type = 'PURCHASE'
                AND (
                  (COALESCE(p.gstin,'') <> '' AND UPPER(TRIM(v.party_gstin)) = UPPER(TRIM(p.gstin)))
                  OR UPPER(TRIM(v.party_name)) = UPPER(TRIM(p.name))
                )
            ) vs ON true
            WHERE p.tenant_id = ${tenantId}::uuid AND ${pEntCond}
              AND p.party_type IN ('VENDOR', 'BOTH')
              AND LOWER(COALESCE(TRIM(p.gst_registration_type), '')) <> 'overseas'
              AND LOWER(COALESCE(TRIM(p.country_of_residence), 'india')) IN ('', 'india')
              AND COALESCE(TRIM(p.udyam_reg_no), '') = ''
              AND LOWER(COALESCE(TRIM(p.msme_enterprise_type), 'unknown')) IN ('', 'unknown')
              AND ${sCond}
            ORDER BY pur_amt DESC, p.name ASC
            LIMIT ${rowLimit} OFFSET ${rowOffset}
          `),
        ]);
        const items = rowsOf(listRes).map((r) => ({
          id: String(r.id),
          kind: "PARTY",
          title: String(r.name || "Vendor"),
          subText: `${String(r.party_type || "VENDOR")}${r.gstin ? ` • GSTIN ${String(r.gstin)}` : ""}${r.pan ? ` • PAN ${String(r.pan)}` : ""}${r.phone ? ` • Mob ${String(r.phone)}` : ""}${r.email ? ` • ${String(r.email)}` : ""} • ${Number(r.pur_cnt || 0)} Purchase bill(s) • Terms ${Number(r.payment_terms_days || 30)}d`,
          entityCode: String(r.entity_code || ""),
          date: String(r.last_dt || ""),
          metric: `₹${Math.abs(Number(r.pur_amt || 0)).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          amount: Number(r.pur_amt || 0),
        }));
        if (exportCsv) {
          return csvResponse(
            `Exception_msme_not_linked_${today}.csv`,
            ["Vendor Name", "Details (GSTIN/PAN/Contact/Purchases)", "Entity", "Last Purchase Date", "Total Purchase Value"],
            items.map((x) => [x.title, x.subText, x.entityCode, x.date, x.metric])
          );
        }
        return NextResponse.json({ ok: true, category, page, pageSize, totalCount: Number(rowsOf(cntRes)[0]?.cnt || 0), rows: items });
      }

      // Voucher-based exceptions
      let vCond: SQL;
      switch (category) {
        case "missing_eway":
          vCond = sql`v.status = 'POSTED' AND v.voucher_type IN ('SALES','PURCHASE') AND ABS(COALESCE(v.total_amount::numeric,0)) >= 50000 AND COALESCE(v.eway_bill_no,'') = ''`;
          break;
        case "missing_gstin":
          vCond = sql`v.status = 'POSTED' AND v.voucher_type IN ('SALES','PURCHASE') AND COALESCE(v.gst_amount::numeric,0) > 0 AND COALESCE(v.party_gstin,'') = ''`;
          break;
        case "missing_supplier_inv":
          vCond = sql`v.status = 'POSTED' AND v.voucher_type = 'PURCHASE' AND COALESCE(v.supplier_invoice_no,'') = ''`;
          break;
        case "uncertain_gst":
          vCond = sql`v.status = 'POSTED' AND v.gst_recon_status = 'UNCERTAIN'`;
          break;
        case "gst_tax_mismatch":
          vCond = sql`v.status = 'POSTED' AND ABS(COALESCE(v.gst_amount::numeric,0) - (COALESCE(v.cgst_amount::numeric,0) + COALESCE(v.sgst_amount::numeric,0) + COALESCE(v.igst_amount::numeric,0) + COALESCE(v.cess_amount::numeric,0))) > 1.00 AND (COALESCE(v.gst_amount::numeric,0) > 0 OR COALESCE(v.cgst_amount::numeric,0) + COALESCE(v.sgst_amount::numeric,0) + COALESCE(v.igst_amount::numeric,0) > 0)`;
          break;
        case "tds_missing_pan":
          vCond = sql`v.status = 'POSTED' AND COALESCE(v.tds_amount::numeric,0) > 0 AND NOT EXISTS (SELECT 1 FROM party_profiles p WHERE p.tenant_id = ${tenantId}::uuid AND lower(trim(p.name)) = lower(trim(v.party_name)) AND (UPPER(TRIM(COALESCE(p.pan,''))) ~ '^[A-Z]{5}[0-9]{4}[A-Z]$' OR UPPER(TRIM(COALESCE(p.gstin,''))) ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]')) AND COALESCE(UPPER(TRIM(v.party_gstin)), '') !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]' AND COALESCE(UPPER(TRIM(v.party_gstin)), '') !~ '^[A-Z]{5}[0-9]{4}[A-Z]$'`;
          break;
        case "tds_high_val_review":
          vCond = sql`v.status = 'POSTED' AND v.voucher_type = 'EXPENSE' AND ABS(COALESCE(v.total_amount::numeric,0)) >= 30000 AND COALESCE(v.tds_amount::numeric,0) = 0`;
          break;
        case "itax_cash_over_10k":
          vCond = sql`v.status = 'POSTED' AND v.voucher_type IN ('PAYMENT','EXPENSE','PURCHASE') AND EXISTS (SELECT 1 FROM journal_lines jl JOIN chart_of_accounts coa ON coa.id = jl.account_id WHERE jl.voucher_id = v.id AND jl.tenant_id = ${tenantId}::uuid AND jl.credit::numeric > 10000 AND (coa.sub_group ILIKE '%cash%' OR coa.parent_group_name ILIKE '%cash%' OR UPPER(TRIM(coa.name)) = 'CASH'))`;
          break;
        case "itax_msme_45d_review":
          vCond = sql`v.status = 'POSTED' AND v.voucher_type = 'PURCHASE' AND v.posting_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND (${today}::date - v.posting_date::date) > 45 AND EXISTS (SELECT 1 FROM party_profiles p WHERE p.tenant_id = ${tenantId}::uuid AND lower(trim(p.name)) = lower(trim(v.party_name)) AND LOWER(COALESCE(TRIM(p.msme_enterprise_type),'')) IN ('micro','small'))`;
          break;
        case "doc_not_linked":
          vCond = sql`v.status = 'POSTED' AND v.voucher_type NOT IN ('SALES','PAYMENT','RECEIPT','CONTRA','BANK','STOCK_JOURNAL','PHYSICAL_STOCK') AND NOT EXISTS (SELECT 1 FROM voucher_attachments va WHERE va.voucher_id = v.id AND va.tenant_id = ${tenantId}::uuid)`;
          break;
        case "optional":
          vCond = sql`v.status = 'OPTIONAL'`;
          break;
        case "cancelled":
          vCond = sql`v.status = 'CANCELLED'`;
          break;
        case "post_dated":
          vCond = sql`v.status = 'POSTED' AND v.posting_date > ${today}`;
          break;
        case "draft":
          vCond = sql`v.status = 'DRAFT'`;
          break;
        default:
          return NextResponse.json({ error: `Unknown exception category: ${category}` }, { status: 400 });
      }

      const sCond = search
        ? sql`(v.party_name ILIKE ${searchPat} OR v.voucher_number ILIKE ${searchPat} OR v.supplier_invoice_no ILIKE ${searchPat} OR v.party_gstin ILIKE ${searchPat} OR v.voucher_type ILIKE ${searchPat})`
        : sql`TRUE`;
      if (viewMode === "party") {
        const [cntRes, listRes] = await Promise.all([
          db.execute(sql`
            SELECT COUNT(*)::int AS cnt FROM (
              SELECT COALESCE(NULLIF(UPPER(TRIM(v.party_name)), ''), 'UNASSIGNED') AS pk
              FROM vouchers v
              WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND ${vCond} AND ${vchTypeCond} AND ${sCond}
              GROUP BY 1
            ) p
          `),
          db.execute(sql`
            SELECT
              COALESCE(NULLIF(TRIM(MAX(v.party_name)), ''), 'Unassigned') AS party_name,
              COUNT(*)::int AS vch_cnt,
              STRING_AGG(DISTINCT v.voucher_type, ', ') AS vtypes,
              STRING_AGG(DISTINCT COALESCE(e.company_code, ''), ', ') AS entities,
              MIN(v.posting_date) AS min_dt,
              MAX(v.posting_date) AS max_dt,
              COALESCE(SUM(ABS(COALESCE(v.total_amount::numeric, 0))), 0)::float8 AS sum_amt
            FROM vouchers v
            LEFT JOIN entities e ON e.id = v.entity_id
            WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND ${vCond} AND ${vchTypeCond} AND ${sCond}
            GROUP BY COALESCE(NULLIF(UPPER(TRIM(v.party_name)), ''), 'UNASSIGNED')
            ORDER BY vch_cnt DESC, sum_amt DESC
            LIMIT ${rowLimit} OFFSET ${rowOffset}
          `),
        ]);
        const items = rowsOf(listRes).map((r) => ({
          id: String(r.party_name || "Unassigned"),
          kind: "PARTY_GROUP",
          title: String(r.party_name || "Unassigned"),
          subText: `${Number(r.vch_cnt || 0)} exception voucher(s) • Types: ${String(r.vtypes || "—")} • Dates: ${String(r.min_dt || "")} → ${String(r.max_dt || "")} — click to view vouchers`,
          entityCode: String(r.entities || ""),
          date: String(r.max_dt || ""),
          metric: `${Number(r.vch_cnt || 0)} vch • ₹${Number(r.sum_amt || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          amount: Number(r.sum_amt || 0),
        }));
        if (exportCsv) {
          return csvResponse(
            `Exception_${category}_PARTY_WISE_${today}.csv`,
            ["Party Name", "Exception Summary", "Entities", "Latest Date", "Count & Total Amount"],
            items.map((x) => [x.title, x.subText, x.entityCode, x.date, x.metric])
          );
        }
        return NextResponse.json({ ok: true, category, viewMode, page, pageSize, totalCount: Number(rowsOf(cntRes)[0]?.cnt || 0), rows: items });
      }

      const [cntRes, listRes] = await Promise.all([
        db.execute(sql`SELECT COUNT(*)::int AS cnt FROM vouchers v WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND ${vCond} AND ${vchTypeCond} AND ${sCond}`),
        db.execute(sql`
          SELECT v.id, v.voucher_number, v.voucher_type, v.posting_date, v.party_name,
                 v.party_gstin, v.supplier_invoice_no, v.eway_bill_no, v.gst_uncertain_reason,
                 v.total_amount::numeric AS total_amount, v.status,
                 e.company_code AS entity_code
          FROM vouchers v
          LEFT JOIN entities e ON e.id = v.entity_id
          WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND ${vCond} AND ${vchTypeCond} AND ${sCond}
          ORDER BY v.posting_date DESC, v.created_at DESC
          LIMIT ${rowLimit} OFFSET ${rowOffset}
        `),
      ]);
      const items = rowsOf(listRes).map((r) => ({
        id: String(r.id),
        kind: "VOUCHER",
        title: `${String(r.party_name || r.voucher_number || "Voucher")}`,
        subText: `${String(r.voucher_type || "")} • ${String(r.voucher_number || "")}${r.supplier_invoice_no ? ` • Ref ${String(r.supplier_invoice_no)}` : ""}${r.gst_uncertain_reason ? ` • ${String(r.gst_uncertain_reason)}` : ""}`,
        entityCode: String(r.entity_code || ""),
        date: String(r.posting_date || ""),
        metric: `₹${Math.abs(Number(r.total_amount || 0)).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        amount: Number(r.total_amount || 0),
      }));
      if (exportCsv) {
        return csvResponse(
          `Exception_${category}_${today}.csv`,
          ["Party / Title", "Voucher Details", "Entity", "Date", "Amount"],
          items.map((x) => [x.title, x.subText, x.entityCode, x.date, x.metric])
        );
      }
      return NextResponse.json({ ok: true, category, page, pageSize, totalCount: Number(rowsOf(cntRes)[0]?.cnt || 0), rows: items });
    }

    // ── 7. 3-BUCKET DOCUMENT AUDIT REPORT (System Auto-Linked | User Linked | Unlinked) × (Transaction-wise | Party-wise) ──
    if (mode === "doc_audit") {
      const bucketRaw = (url.searchParams.get("bucket") || "system_linked").toLowerCase();
      const bucket: "system_linked" | "user_linked" | "unlinked" =
        bucketRaw === "user_linked"
          ? "user_linked"
          : bucketRaw === "unlinked"
            ? "unlinked"
            : "system_linked";
      const groupBy: "transaction" | "party" =
        (url.searchParams.get("groupBy") || "transaction").toLowerCase() === "party" ? "party" : "transaction";
      const partyFilter = (url.searchParams.get("partyFilter") || "").trim();
      const vchTypeFilter = (url.searchParams.get("vchType") || "ALL").trim().toUpperCase();

      const countsRes = await db.execute(sql`
        SELECT
          (SELECT COUNT(DISTINCT va.voucher_id)::int FROM voucher_attachments va
            JOIN vouchers vx ON vx.id = va.voucher_id AND vx.tenant_id = va.tenant_id AND vx.status = 'POSTED'
            WHERE va.tenant_id = ${tenantId}::uuid AND COALESCE(va.link_source,'USER') = 'SYSTEM'
              AND ${entityIds.length > 0 ? sql`vx.entity_id = ANY(${sql.raw(`ARRAY[${entityIds.map((id) => `'${id}'::uuid`).join(",")}]`)})` : sql`TRUE`}) AS sys_vch,
          (SELECT COUNT(*)::int FROM voucher_attachments va
            JOIN vouchers vx ON vx.id = va.voucher_id AND vx.tenant_id = va.tenant_id AND vx.status = 'POSTED'
            WHERE va.tenant_id = ${tenantId}::uuid AND COALESCE(va.link_source,'USER') = 'SYSTEM'
              AND ${entityIds.length > 0 ? sql`vx.entity_id = ANY(${sql.raw(`ARRAY[${entityIds.map((id) => `'${id}'::uuid`).join(",")}]`)})` : sql`TRUE`}) AS sys_files,
          (SELECT COUNT(DISTINCT va.voucher_id)::int FROM voucher_attachments va
            JOIN vouchers vx ON vx.id = va.voucher_id AND vx.tenant_id = va.tenant_id AND vx.status = 'POSTED'
            WHERE va.tenant_id = ${tenantId}::uuid AND COALESCE(va.link_source,'USER') = 'USER'
              AND ${entityIds.length > 0 ? sql`vx.entity_id = ANY(${sql.raw(`ARRAY[${entityIds.map((id) => `'${id}'::uuid`).join(",")}]`)})` : sql`TRUE`}) AS usr_vch,
          (SELECT COUNT(*)::int FROM voucher_attachments va
            JOIN vouchers vx ON vx.id = va.voucher_id AND vx.tenant_id = va.tenant_id AND vx.status = 'POSTED'
            WHERE va.tenant_id = ${tenantId}::uuid AND COALESCE(va.link_source,'USER') = 'USER'
              AND ${entityIds.length > 0 ? sql`vx.entity_id = ANY(${sql.raw(`ARRAY[${entityIds.map((id) => `'${id}'::uuid`).join(",")}]`)})` : sql`TRUE`}) AS usr_files,
          (SELECT COUNT(*)::int FROM vouchers v
            WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND v.status = 'POSTED'
              AND v.voucher_type NOT IN ('SALES','PAYMENT','RECEIPT','CONTRA','BANK','STOCK_JOURNAL','PHYSICAL_STOCK')
              AND NOT EXISTS (SELECT 1 FROM voucher_attachments va WHERE va.voucher_id = v.id AND va.tenant_id = ${tenantId}::uuid)) AS unlinked_vch
      `);
      const cRow = rowsOf(countsRes)[0] ?? {};
      const counts = {
        systemLinkedVouchers: Number(cRow.sys_vch || 0),
        systemLinkedFiles: Number(cRow.sys_files || 0),
        userLinkedVouchers: Number(cRow.usr_vch || 0),
        userLinkedFiles: Number(cRow.usr_files || 0),
        unlinkedVouchers: Number(cRow.unlinked_vch || 0),
      };

      const bucketCond: SQL =
        bucket === "system_linked"
          ? sql`EXISTS (SELECT 1 FROM voucher_attachments va WHERE va.voucher_id = v.id AND va.tenant_id = ${tenantId}::uuid AND COALESCE(va.link_source,'USER') = 'SYSTEM')`
          : bucket === "user_linked"
            ? sql`EXISTS (SELECT 1 FROM voucher_attachments va WHERE va.voucher_id = v.id AND va.tenant_id = ${tenantId}::uuid AND COALESCE(va.link_source,'USER') = 'USER')`
            : sql`v.voucher_type NOT IN ('SALES','PAYMENT','RECEIPT','CONTRA','BANK','STOCK_JOURNAL','PHYSICAL_STOCK') AND NOT EXISTS (SELECT 1 FROM voucher_attachments va WHERE va.voucher_id = v.id AND va.tenant_id = ${tenantId}::uuid)`;

      const vtCond: SQL =
        vchTypeFilter && vchTypeFilter !== "ALL"
          ? sql`v.voucher_type = ${vchTypeFilter}`
          : sql`TRUE`;
      const pCond: SQL = partyFilter
        ? sql`COALESCE(NULLIF(TRIM(v.party_name), ''), '(No Party)') = ${partyFilter}`
        : sql`TRUE`;
      const searchPat = search ? `%${search}%` : "";
      const sCond: SQL = search
        ? sql`(v.party_name ILIKE ${searchPat} OR v.party_gstin ILIKE ${searchPat} OR v.voucher_number ILIKE ${searchPat} OR v.supplier_invoice_no ILIKE ${searchPat} OR v.bill_of_entry_no ILIKE ${searchPat} OR v.bill_of_lading_no ILIKE ${searchPat} OR v.port_code ILIKE ${searchPat} OR v.voucher_type ILIKE ${searchPat})`
        : sql`TRUE`;

      const rowLimit = exportCsv ? 100000 : pageSize;
      const rowOffset = exportCsv ? 0 : offset;

      if (groupBy === "party") {
        const srcFilterSql =
          bucket === "system_linked"
            ? sql`AND COALESCE(va.link_source,'USER') = 'SYSTEM'`
            : bucket === "user_linked"
              ? sql`AND COALESCE(va.link_source,'USER') = 'USER'`
              : sql``;
        const [cntRes, listRes] = await Promise.all([
          db.execute(sql`
            SELECT COUNT(*)::int AS cnt FROM (
              SELECT COALESCE(NULLIF(TRIM(v.party_name), ''), '(No Party)') AS pname,
                     COALESCE(NULLIF(TRIM(v.party_gstin), ''), '') AS pgstin
              FROM vouchers v
              WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND v.status = 'POSTED'
                AND ${bucketCond} AND ${vtCond} AND ${pCond} AND ${sCond}
              GROUP BY 1, 2
            ) g
          `),
          db.execute(sql`
            SELECT
              COALESCE(NULLIF(TRIM(v.party_name), ''), '(No Party)') AS party_name,
              COALESCE(NULLIF(TRIM(v.party_gstin), ''), '') AS party_gstin,
              COUNT(DISTINCT v.id)::int AS voucher_count,
              COALESCE(SUM(CASE WHEN va.id IS NOT NULL THEN 1 ELSE 0 END), 0)::int AS doc_count,
              SUM(ABS(COALESCE(v.total_amount::numeric, 0)) / GREATEST(COALESCE(vc.att_cnt, 1), 1))::numeric(18,2) AS total_amount,
              MIN(v.posting_date) AS min_date,
              MAX(v.posting_date) AS max_date,
              STRING_AGG(DISTINCT COALESCE(e.company_code,''), ', ') AS entity_codes,
              STRING_AGG(DISTINCT v.voucher_type, ', ') AS voucher_types
            FROM vouchers v
            LEFT JOIN entities e ON e.id = v.entity_id
            LEFT JOIN LATERAL (
              SELECT COUNT(*)::int AS att_cnt FROM voucher_attachments va2
              WHERE va2.voucher_id = v.id AND va2.tenant_id = ${tenantId}::uuid
            ) vc ON true
            LEFT JOIN voucher_attachments va ON va.voucher_id = v.id AND va.tenant_id = ${tenantId}::uuid ${srcFilterSql}
            WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND v.status = 'POSTED'
              AND ${bucketCond} AND ${vtCond} AND ${pCond} AND ${sCond}
            GROUP BY 1, 2
            ORDER BY voucher_count DESC, total_amount DESC
            LIMIT ${rowLimit} OFFSET ${rowOffset}
          `),
        ]);
        const partyRows = rowsOf(listRes).map((r) => ({
          partyName: String(r.party_name || "(No Party)"),
          partyGstin: String(r.party_gstin || ""),
          voucherCount: Number(r.voucher_count || 0),
          docCount: Number(r.doc_count || 0),
          totalAmount: Number(r.total_amount || 0),
          minDate: String(r.min_date || ""),
          maxDate: String(r.max_date || ""),
          entityCodes: String(r.entity_codes || ""),
          voucherTypes: String(r.voucher_types || ""),
        }));
        if (exportCsv) {
          return csvResponse(
            `DocAudit_${bucket}_PartyWise_${today}.csv`,
            ["Party Name", "GSTIN", "Entities", "Voucher Types", "Vouchers", "Docs Linked", "Total Amount", "From Date", "To Date"],
            partyRows.map((x) => [x.partyName, x.partyGstin, x.entityCodes, x.voucherTypes, x.voucherCount, x.docCount, x.totalAmount.toFixed(2), x.minDate, x.maxDate])
          );
        }
        return NextResponse.json({
          ok: true,
          mode: "doc_audit",
          bucket,
          groupBy,
          counts,
          page,
          pageSize,
          totalCount: Number(rowsOf(cntRes)[0]?.cnt || 0),
          partyRows,
        });
      }

      // Transaction-wise view
      const srcFilterJoin =
        bucket === "system_linked"
          ? sql`AND COALESCE(va.link_source,'USER') = 'SYSTEM'`
          : bucket === "user_linked"
            ? sql`AND COALESCE(va.link_source,'USER') = 'USER'`
            : sql``;
      const [cntRes, listRes] = await Promise.all([
        db.execute(sql`
          SELECT COUNT(*)::int AS cnt
          FROM vouchers v
          WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND v.status = 'POSTED'
            AND ${bucketCond} AND ${vtCond} AND ${pCond} AND ${sCond}
        `),
        db.execute(sql`
          SELECT
            v.id,
            v.entity_id,
            v.posting_date,
            v.voucher_type,
            v.voucher_number,
            v.supplier_invoice_no,
            v.bill_of_entry_no,
            v.bill_of_entry_date,
            v.port_code,
            v.bill_of_lading_no,
            v.bill_of_lading_date,
            COALESCE((
              SELECT COALESCE(NULLIF(ida.extra_unstructured_jsonb->'customsMeta'->>'containerNo', ''), NULLIF(ial.container_no, ''), '')
              FROM import_document_archives ida
              LEFT JOIN import_archive_logistics ial ON ial.archive_id = ida.id
              WHERE ida.voucher_id = v.id AND ida.tenant_id = ${tenantId}::uuid
              ORDER BY ida.created_at DESC
              LIMIT 1
            ), '') AS container_no,
            v.party_name,
            v.party_gstin,
            v.total_amount::numeric AS total_amount,
            COALESCE(e.company_code, '') AS entity_code,
            COALESCE((
              SELECT JSON_AGG(
                JSON_BUILD_OBJECT(
                  'id', va.id,
                  'fileName', va.file_name,
                  'url', va.web_view_link,
                  'linkSource', COALESCE(va.link_source, 'USER')
                ) ORDER BY va.created_at DESC
              )
              FROM voucher_attachments va
              WHERE va.voucher_id = v.id AND va.tenant_id = ${tenantId}::uuid ${srcFilterJoin}
            ), '[]'::json) AS docs_json
          FROM vouchers v
          LEFT JOIN entities e ON e.id = v.entity_id
          WHERE v.tenant_id = ${tenantId}::uuid AND ${vchEntCond} AND v.status = 'POSTED'
            AND ${bucketCond} AND ${vtCond} AND ${pCond} AND ${sCond}
          ORDER BY v.posting_date DESC, v.created_at DESC
          LIMIT ${rowLimit} OFFSET ${rowOffset}
        `),
      ]);
      const txRows = rowsOf(listRes).map((r) => {
        const docs = Array.isArray(r.docs_json) ? (r.docs_json as Array<{ id: string; fileName: string; url: string; linkSource: string }>) : [];
        return {
          id: String(r.id),
          entityId: String(r.entity_id || ""),
          postingDate: String(r.posting_date || ""),
          voucherType: String(r.voucher_type || ""),
          voucherNumber: String(r.voucher_number || ""),
          supplierInvoiceNo: String(r.supplier_invoice_no || ""),
          billOfEntryNo: String(r.bill_of_entry_no || ""),
          billOfEntryDate: String(r.bill_of_entry_date || ""),
          portCode: String(r.port_code || ""),
          billOfLadingNo: String(r.bill_of_lading_no || ""),
          billOfLadingDate: String(r.bill_of_lading_date || ""),
          containerNo: String(r.container_no || ""),
          partyName: String(r.party_name || ""),
          partyGstin: String(r.party_gstin || ""),
          totalAmount: Number(r.total_amount || 0),
          entityCode: String(r.entity_code || ""),
          docCount: docs.length,
          docs,
        };
      });
      if (exportCsv) {
        return csvResponse(
          `DocAudit_${bucket}_TransactionWise_${today}.csv`,
          ["Date", "Entity", "Type", "Voucher No", "Supplier Inv#", "BOE#", "BOE / Port Date", "Port Code", "BL / AWB No", "BL Date", "Container No", "Party", "GSTIN", "Amount", "Doc Count", "Files"],
          txRows.map((x) => [x.postingDate, x.entityCode, x.voucherType, x.voucherNumber, x.supplierInvoiceNo, x.billOfEntryNo, x.billOfEntryDate, x.portCode, x.billOfLadingNo, x.billOfLadingDate, x.containerNo, x.partyName, x.partyGstin, x.totalAmount.toFixed(2), x.docCount, x.docs.map((d) => d.fileName).join(" | ")])
        );
      }
      return NextResponse.json({
        ok: true,
        mode: "doc_audit",
        bucket,
        groupBy,
        counts,
        page,
        pageSize,
        totalCount: Number(rowsOf(cntRes)[0]?.cnt || 0),
        txRows,
      });
    }

    return NextResponse.json({ error: `Unsupported quick-reports mode: ${mode}` }, { status: 400 });
  } catch (err) {
    console.error("[quick-reports GET error]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Quick report query failed" },
      { status: 500 }
    );
  }
}
