import { NextResponse, connection } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { db, entities, mlModelRegistry } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RowObj = Record<string, unknown>;
function rowsOf<T = RowObj>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[];
  if (res && typeof res === "object" && "rows" in res && Array.isArray((res as { rows?: unknown }).rows)) {
    return (res as { rows: T[] }).rows;
  }
  return [];
}

function ymToFp(ym: string): string {
  const [y, m] = ym.split("-");
  if (!y || !m) return ym;
  return `${m.padStart(2, "0")}${y}`;
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = (url.searchParams.get("tenantId") || "").trim();
  const entityId = (url.searchParams.get("entityId") || "").trim();
  const returnType = (url.searchParams.get("returnType") || "ALL").trim().toUpperCase();
  const fromYm = (url.searchParams.get("fromYm") || "").trim();
  const toYm = (url.searchParams.get("toYm") || "").trim();
  const download = url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true";

  if (!UUID_RX.test(tenantId) || !UUID_RX.test(entityId)) {
    return NextResponse.json({ error: "Valid tenantId and entityId UUIDs required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }

  const [ent] = await db
    .select({ id: entities.id, name: entities.name, company_code: entities.company_code, gstin: entities.gstin, is_gst_registered: entities.is_gst_registered })
    .from(entities)
    .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
    .limit(1);
  if (!ent) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

  const fromCond = /^\d{4}-\d{2}$/.test(fromYm) ? sql`LEFT(v.posting_date, 7) >= ${fromYm}` : sql`TRUE`;
  const toCond = /^\d{4}-\d{2}$/.test(toYm) ? sql`LEFT(v.posting_date, 7) <= ${toYm}` : sql`TRUE`;

  const [periodRes, b2bRes, hubRow] = await Promise.all([
    db.execute(sql`
      SELECT
        LEFT(v.posting_date, 7) AS ym,
        COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.voucher_type IN ('SALES','CREDIT_NOTE','DEBIT_NOTE'))::int AS sales_cnt,
        COUNT(*) FILTER (WHERE v.status = 'CANCELLED' AND v.voucher_type IN ('SALES','CREDIT_NOTE','DEBIT_NOTE'))::int AS sales_cancelled_cnt,
        COUNT(*) FILTER (WHERE v.status = 'POSTED' AND v.voucher_type = 'PURCHASE')::int AS pur_cnt,
        COALESCE(SUM(CASE WHEN v.status = 'POSTED' AND v.voucher_type = 'SALES' THEN v.taxable_amount::numeric ELSE 0 END), 0)::numeric AS out_taxable,
        COALESCE(SUM(CASE WHEN v.status = 'POSTED' AND v.voucher_type = 'SALES' THEN v.igst_amount::numeric ELSE 0 END), 0)::numeric AS out_igst,
        COALESCE(SUM(CASE WHEN v.status = 'POSTED' AND v.voucher_type = 'SALES' THEN v.cgst_amount::numeric ELSE 0 END), 0)::numeric AS out_cgst,
        COALESCE(SUM(CASE WHEN v.status = 'POSTED' AND v.voucher_type = 'SALES' THEN v.sgst_amount::numeric ELSE 0 END), 0)::numeric AS out_sgst,
        COALESCE(SUM(CASE WHEN v.status = 'POSTED' AND v.voucher_type = 'SALES' THEN v.cess_amount::numeric ELSE 0 END), 0)::numeric AS out_cess,
        COALESCE(SUM(CASE WHEN v.status = 'POSTED' AND v.voucher_type = 'PURCHASE' THEN v.taxable_amount::numeric ELSE 0 END), 0)::numeric AS in_taxable,
        COALESCE(SUM(CASE WHEN v.status = 'POSTED' AND v.voucher_type = 'PURCHASE' THEN v.igst_amount::numeric ELSE 0 END), 0)::numeric AS in_igst,
        COALESCE(SUM(CASE WHEN v.status = 'POSTED' AND v.voucher_type = 'PURCHASE' THEN v.cgst_amount::numeric ELSE 0 END), 0)::numeric AS in_cgst,
        COALESCE(SUM(CASE WHEN v.status = 'POSTED' AND v.voucher_type = 'PURCHASE' THEN v.sgst_amount::numeric ELSE 0 END), 0)::numeric AS in_sgst,
        COALESCE(SUM(CASE WHEN v.status = 'POSTED' AND v.voucher_type = 'PURCHASE' THEN v.cess_amount::numeric ELSE 0 END), 0)::numeric AS in_cess
      FROM vouchers v
      WHERE v.tenant_id = ${tenantId}::uuid
        AND v.entity_id = ${entityId}::uuid
        AND ${fromCond}
        AND ${toCond}
      GROUP BY 1
      ORDER BY 1 ASC
    `),
    returnType === "GSTR3B"
      ? Promise.resolve([])
      : db.execute(sql`
          SELECT
            LEFT(v.posting_date, 7) AS ym,
            UPPER(TRIM(COALESCE(v.party_gstin,''))) AS ctin,
            v.voucher_number AS inum,
            v.posting_date AS idt,
            v.total_amount::numeric AS val,
            v.taxable_amount::numeric AS txval,
            v.igst_amount::numeric AS iamt,
            v.cgst_amount::numeric AS camt,
            v.sgst_amount::numeric AS samt,
            v.cess_amount::numeric AS csamt,
            v.is_rcm AS rchrg,
            COALESCE(v.place_of_supply, '') AS pos
          FROM vouchers v
          WHERE v.tenant_id = ${tenantId}::uuid
            AND v.entity_id = ${entityId}::uuid
            AND v.status = 'POSTED'
            AND v.voucher_type = 'SALES'
            AND LENGTH(TRIM(COALESCE(v.party_gstin,''))) = 15
            AND ${fromCond}
            AND ${toCond}
          ORDER BY v.posting_date ASC, v.voucher_number ASC
        `),
    db
      .select({ parameters_json: mlModelRegistry.parameters_json })
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, `gst_portal_hub:${tenantId}:${entityId}`))
      .limit(1),
  ]);

  let savedSnapshots: Array<Record<string, unknown>> = [];
  if (hubRow[0]?.parameters_json) {
    try {
      const parsed = JSON.parse(hubRow[0].parameters_json) as { ledgerSnapshots?: Array<Record<string, unknown>> };
      if (Array.isArray(parsed.ledgerSnapshots)) savedSnapshots = parsed.ledgerSnapshots;
    } catch {
      savedSnapshots = [];
    }
  }
  const snapByFp = new Map<string, Record<string, unknown>>();
  for (const s of savedSnapshots) {
    if (typeof s.returnPeriod === "string") snapByFp.set(s.returnPeriod, s);
  }

  const b2bByYm = new Map<string, Array<Record<string, unknown>>>();
  for (const r of rowsOf(b2bRes)) {
    const ym = String(r.ym || "");
    const list = b2bByYm.get(ym) ?? [];
    list.push({
      ctin: String(r.ctin || ""),
      inum: String(r.inum || ""),
      idt: String(r.idt || ""),
      val: Number(Number(r.val || 0).toFixed(2)),
      txval: Number(Number(r.txval || 0).toFixed(2)),
      iamt: Number(Number(r.iamt || 0).toFixed(2)),
      camt: Number(Number(r.camt || 0).toFixed(2)),
      samt: Number(Number(r.samt || 0).toFixed(2)),
      csamt: Number(Number(r.csamt || 0).toFixed(2)),
      rchrg: Boolean(r.rchrg) ? "Y" : "N",
      pos: String(r.pos || ""),
    });
    b2bByYm.set(ym, list);
  }

  const periods = rowsOf(periodRes).map((r) => {
    const ym = String(r.ym || "");
    const fp = ymToFp(ym);
    const b2bRows = b2bByYm.get(ym) ?? [];
    const salesCancelled = Number(r.sales_cancelled_cnt || 0);
    const gstr1Json =
      returnType === "GSTR3B"
        ? undefined
        : {
            gstin: ent.gstin || "",
            fp,
            b2bCount: b2bRows.length,
            b2b: b2bRows,
            doc_issue: {
              doc_det: [
                {
                  doc_num: 1,
                  doc_typ: "Invoices for outward supply",
                  totnum: Number(r.sales_cnt || 0) + salesCancelled,
                  cancel: salesCancelled,
                  net_issue: Number(r.sales_cnt || 0),
                },
              ],
            },
          };
    const gstr3bJson =
      returnType === "GSTR1"
        ? undefined
        : {
            gstin: ent.gstin || "",
            ret_period: fp,
            sup_details: {
              osup_det: {
                txval: Number(Number(r.out_taxable || 0).toFixed(2)),
                iamt: Number(Number(r.out_igst || 0).toFixed(2)),
                camt: Number(Number(r.out_cgst || 0).toFixed(2)),
                samt: Number(Number(r.out_sgst || 0).toFixed(2)),
                csamt: Number(Number(r.out_cess || 0).toFixed(2)),
              },
            },
            itc_elg: {
              itc_avl: [
                {
                  ty: "OTH",
                  iamt: Number(Number(r.in_igst || 0).toFixed(2)),
                  camt: Number(Number(r.in_cgst || 0).toFixed(2)),
                  samt: Number(Number(r.in_sgst || 0).toFixed(2)),
                  csamt: Number(Number(r.in_cess || 0).toFixed(2)),
                },
              ],
            },
          };
    return {
      ym,
      fp,
      source: snapByFp.has(fp) ? "BOOKS_AND_PORTAL_SNAPSHOT" : "BOOKS_LIVE_DB",
      portalSnapshot: snapByFp.get(fp) ?? null,
      salesCount: Number(r.sales_cnt || 0),
      salesCancelledCount: salesCancelled,
      purchaseCount: Number(r.pur_cnt || 0),
      outTaxable: Number(Number(r.out_taxable || 0).toFixed(2)),
      outIgst: Number(Number(r.out_igst || 0).toFixed(2)),
      outCgst: Number(Number(r.out_cgst || 0).toFixed(2)),
      outSgst: Number(Number(r.out_sgst || 0).toFixed(2)),
      inTaxable: Number(Number(r.in_taxable || 0).toFixed(2)),
      inIgst: Number(Number(r.in_igst || 0).toFixed(2)),
      inCgst: Number(Number(r.in_cgst || 0).toFixed(2)),
      inSgst: Number(Number(r.in_sgst || 0).toFixed(2)),
      ...(gstr1Json ? { gstr1Json } : {}),
      ...(gstr3bJson ? { gstr3bJson } : {}),
    };
  });

  const payload = {
    ok: true,
    generatedAt: new Date().toISOString(),
    company: { id: ent.id, name: ent.name, code: ent.company_code, gstin: ent.gstin, isGstRegistered: ent.is_gst_registered },
    returnType,
    periodCount: periods.length,
    range: periods.length > 0 ? { firstFp: periods[0].fp, lastFp: periods[periods.length - 1].fp, firstYm: periods[0].ym, lastYm: periods[periods.length - 1].ym } : null,
    note: "Built from live PostgreSQL books (incl. cancelled invoice serial counts in GSTR-1 Table 13) + any synced GST Portal snapshots. Connect live GSP/OTP credentials to pull direct GSTN portal files.",
    periods,
  };

  if (download) {
    const safeCode = (ent.company_code || "COMPANY").replace(/[^A-Z0-9_-]/gi, "_");
    return new NextResponse(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="GST_All_Periods_${safeCode}_${returnType}.json"`,
        "Cache-Control": "no-store",
      },
    });
  }

  return NextResponse.json(payload);
}
