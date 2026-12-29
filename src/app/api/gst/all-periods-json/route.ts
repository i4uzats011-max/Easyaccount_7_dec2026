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
  const returnsParam = (url.searchParams.get("returns") || "").trim().toUpperCase();
  const ledgersParam = (url.searchParams.get("ledgers") || "").trim().toUpperCase();
  const fromYm = (url.searchParams.get("fromYm") || "").trim();
  const toYm = (url.searchParams.get("toYm") || "").trim();
  const viaPortalApi = url.searchParams.get("viaPortalApi") === "1" || url.searchParams.get("viaPortalApi") === "true";
  const download = url.searchParams.get("download") === "1" || url.searchParams.get("download") === "true";

  const selectedReturns = new Set(
    returnsParam
      ? returnsParam.split(",").map((s) => s.trim()).filter(Boolean)
      : returnType === "GSTR1"
        ? ["GSTR1"]
        : returnType === "GSTR3B"
          ? ["GSTR3B"]
          : ["GSTR1", "GSTR2A", "GSTR2B", "GSTR3B"]
  );
  const selectedLedgers = new Set(
    ledgersParam
      ? ledgersParam.split(",").map((s) => s.trim()).filter(Boolean)
      : ["CREDIT_LEDGER", "CASH_LEDGER", "LIABILITY_LEDGER"]
  );
  const wantGstr1 = selectedReturns.has("GSTR1") || selectedReturns.has("GSTR9") || selectedReturns.has("GSTR9C");
  const wantGstr3b = selectedReturns.has("GSTR3B") || selectedReturns.has("GSTR9") || selectedReturns.has("GSTR9C") || selectedReturns.has("CMP08");
  const wantInwardB2b = selectedReturns.has("GSTR2A") || selectedReturns.has("GSTR2B");

  if (!UUID_RX.test(tenantId) || !UUID_RX.test(entityId)) {
    return NextResponse.json({ error: "Valid tenantId and entityId UUIDs required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }

  const [ent] = await db
    .select({
      id: entities.id,
      name: entities.name,
      company_code: entities.company_code,
      gstin: entities.gstin,
      is_gst_registered: entities.is_gst_registered,
      eway_username: entities.eway_username,
      eway_api_key_enc: entities.eway_api_key_enc,
    })
    .from(entities)
    .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
    .limit(1);
  if (!ent) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

  const gspConfigured = Boolean(ent.eway_username?.trim() && ent.eway_api_key_enc?.trim());

  const fromCond = /^\d{4}-\d{2}$/.test(fromYm) ? sql`LEFT(v.posting_date, 7) >= ${fromYm}` : sql`TRUE`;
  const toCond = /^\d{4}-\d{2}$/.test(toYm) ? sql`LEFT(v.posting_date, 7) <= ${toYm}` : sql`TRUE`;

  const [periodRes, b2bRes, inB2bRes, hubRow] = await Promise.all([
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
    !wantGstr1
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
    !wantInwardB2b
      ? Promise.resolve([])
      : db.execute(sql`
          SELECT
            LEFT(v.posting_date, 7) AS ym,
            UPPER(TRIM(COALESCE(v.party_gstin,''))) AS ctin,
            COALESCE(NULLIF(v.supplier_invoice_no,''), v.voucher_number) AS inum,
            v.posting_date AS idt,
            v.total_amount::numeric AS val,
            v.taxable_amount::numeric AS txval,
            v.igst_amount::numeric AS iamt,
            v.cgst_amount::numeric AS camt,
            v.sgst_amount::numeric AS samt,
            v.cess_amount::numeric AS csamt
          FROM vouchers v
          WHERE v.tenant_id = ${tenantId}::uuid
            AND v.entity_id = ${entityId}::uuid
            AND v.status = 'POSTED'
            AND v.voucher_type = 'PURCHASE'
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
  let savedChallans: Array<Record<string, unknown>> = [];
  if (hubRow[0]?.parameters_json) {
    try {
      const parsed = JSON.parse(hubRow[0].parameters_json) as { ledgerSnapshots?: Array<Record<string, unknown>>; challans?: Array<Record<string, unknown>> };
      if (Array.isArray(parsed.ledgerSnapshots)) savedSnapshots = parsed.ledgerSnapshots;
      if (Array.isArray(parsed.challans)) savedChallans = parsed.challans;
    } catch {
      savedSnapshots = [];
      savedChallans = [];
    }
  }
  const snapByFp = new Map<string, Record<string, unknown>>();
  for (const s of savedSnapshots) {
    if (typeof s.returnPeriod === "string") snapByFp.set(s.returnPeriod, s);
  }

  const inB2bByYm = new Map<string, Array<Record<string, unknown>>>();
  for (const r of rowsOf(inB2bRes)) {
    const ym = String(r.ym || "");
    const list = inB2bByYm.get(ym) ?? [];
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
    });
    inB2bByYm.set(ym, list);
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
    const inB2bRows = inB2bByYm.get(ym) ?? [];
    const salesCancelled = Number(r.sales_cancelled_cnt || 0);
    const outIgst = Number(Number(r.out_igst || 0).toFixed(2));
    const outCgst = Number(Number(r.out_cgst || 0).toFixed(2));
    const outSgst = Number(Number(r.out_sgst || 0).toFixed(2));
    const outCess = Number(Number(r.out_cess || 0).toFixed(2));
    const inIgst = Number(Number(r.in_igst || 0).toFixed(2));
    const inCgst = Number(Number(r.in_cgst || 0).toFixed(2));
    const inSgst = Number(Number(r.in_sgst || 0).toFixed(2));
    const inCess = Number(Number(r.in_cess || 0).toFixed(2));
    const netLiability = Math.max(0, Number(((outIgst + outCgst + outSgst + outCess) - (inIgst + inCgst + inSgst + inCess)).toFixed(2)));
    const gstr1Json = !wantGstr1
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
    const gstr2Json = !wantInwardB2b
      ? undefined
      : {
          gstin: ent.gstin || "",
          fp,
          b2bCount: inB2bRows.length,
          b2b: inB2bRows,
        };
    const gstr3bJson = !wantGstr3b
      ? undefined
      : {
          gstin: ent.gstin || "",
          ret_period: fp,
          sup_details: {
            osup_det: {
              txval: Number(Number(r.out_taxable || 0).toFixed(2)),
              iamt: outIgst,
              camt: outCgst,
              samt: outSgst,
              csamt: outCess,
            },
          },
          itc_elg: {
            itc_avl: [{ ty: "OTH", iamt: inIgst, camt: inCgst, samt: inSgst, csamt: inCess }],
          },
        };
    const ledgers: Record<string, unknown> = {};
    if (selectedLedgers.has("CREDIT_LEDGER")) {
      ledgers.creditLedger = { igst: inIgst, cgst: inCgst, samt: inSgst, cess: inCess, total: Number((inIgst + inCgst + inSgst + inCess).toFixed(2)) };
    }
    if (selectedLedgers.has("LIABILITY_LEDGER")) {
      ledgers.liabilityLedger = { igst: outIgst, cgst: outCgst, sgst: outSgst, cess: outCess, total: Number((outIgst + outCgst + outSgst + outCess).toFixed(2)) };
    }
    if (selectedLedgers.has("CASH_LEDGER")) {
      ledgers.cashLedgerEst = { netCashRequired: netLiability };
    }
    return {
      ym,
      fp,
      source: snapByFp.has(fp) ? "BOOKS_AND_PORTAL_SNAPSHOT" : "BOOKS_LIVE_DB",
      portalSnapshot: snapByFp.get(fp) ?? null,
      salesCount: Number(r.sales_cnt || 0),
      salesCancelledCount: salesCancelled,
      purchaseCount: Number(r.pur_cnt || 0),
      outTaxable: Number(Number(r.out_taxable || 0).toFixed(2)),
      outIgst,
      outCgst,
      outSgst,
      inTaxable: Number(Number(r.in_taxable || 0).toFixed(2)),
      inIgst,
      inCgst,
      inSgst,
      netCashEst: netLiability,
      ...(Object.keys(ledgers).length > 0 ? { ledgers } : {}),
      ...(gstr1Json ? { gstr1Json } : {}),
      ...(gstr2Json ? { gstr2Json } : {}),
      ...(gstr3bJson ? { gstr3bJson } : {}),
    };
  });

  const electronicLedgersSummary = {
    creditLedgerTotal: Number(periods.reduce((s, p) => s + p.inIgst + p.inCgst + p.inSgst, 0).toFixed(2)),
    liabilityLedgerTotal: Number(periods.reduce((s, p) => s + p.outIgst + p.outCgst + p.outSgst, 0).toFixed(2)),
    cashLedgerEstTotal: Number(periods.reduce((s, p) => s + p.netCashEst, 0).toFixed(2)),
    paymentDetailsCount: selectedLedgers.has("PAYMENT_DETAILS") ? savedChallans.length : 0,
    ...(selectedLedgers.has("PAYMENT_DETAILS") ? { paymentDetails: savedChallans } : {}),
  };

  const payload = {
    ok: true,
    generatedAt: new Date().toISOString(),
    company: { id: ent.id, name: ent.name, code: ent.company_code, gstin: ent.gstin, isGstRegistered: ent.is_gst_registered },
    selectedReturns: Array.from(selectedReturns),
    selectedLedgers: Array.from(selectedLedgers),
    periodFilter: { fromYm: fromYm || "START", toYm: toYm || "LATEST" },
    portalApiBridge: {
      requestedViaPortalApi: viaPortalApi,
      liveGspConfigured: gspConfigured,
      status: gspConfigured ? "LIVE_GSP_READY" : "BOOKS_AND_SNAPSHOTS_ONLY_NO_LIVE_GSP_KEY",
      message: gspConfigured
        ? "Live GSP credentials configured — trigger OTP session in GSP Console for direct GSTN portal sync."
        : "No live GSP API key saved for this company yet; returned live PostgreSQL books JSON + any saved portal snapshots (zero fabricated portal filings).",
    },
    returnType,
    periodCount: periods.length,
    range: periods.length > 0 ? { firstFp: periods[0].fp, lastFp: periods[periods.length - 1].fp, firstYm: periods[0].ym, lastYm: periods[periods.length - 1].ym } : null,
    electronicLedgersSummary,
    note: "Built from live PostgreSQL books (incl. cancelled invoice serial counts in GSTR-1 Table 13) + any synced GST Portal snapshots.",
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
