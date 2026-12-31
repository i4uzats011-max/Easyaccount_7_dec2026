import { NextResponse, connection } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, mlModelRegistry, voucherInventoryLines, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import { extractCleanHsCode } from "@/lib/hsn-catalog";
import { evaluateConditionalHsnGstRule } from "@/lib/hsn-conditional-rules";
import { computeItemHsnMatchPct, resolveHsnRateAsOfDate, type HsnRateHistoryEntry } from "@/lib/hsn-master-db";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function confirmationKey(tenantId: string): string {
  return `gst_exception_confirmations:${tenantId}`;
}

export interface GstExceptionConfirmationRecord {
  fingerprint: string;
  voucherId: string;
  lineId: string;
  voucherNo: string;
  issueType: string;
  remarks: string;
  confirmedBy: string;
  confirmedAt: string;
}

async function loadConfirmations(tenantId: string): Promise<GstExceptionConfirmationRecord[]> {
  const [row] = await db
    .select({ jsonb: mlModelRegistry.parameters_jsonb })
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, confirmationKey(tenantId)))
    .limit(1);
  const items = (row?.jsonb as { items?: GstExceptionConfirmationRecord[] } | null)?.items;
  return Array.isArray(items) ? items : [];
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const entityId = url.searchParams.get("entityId") || "";
  if (!UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const effectiveEntityId = access.permissions.entityId || (UUID_RE.test(entityId) ? entityId : "");

  // Fetch recent POSTED voucher inventory lines (up to 400 lines for snappy audit view)
  const lines = await db
    .select({
      lineId: voucherInventoryLines.id,
      voucherId: vouchers.id,
      voucherNo: vouchers.voucher_number,
      voucherType: vouchers.voucher_type,
      postingDate: vouchers.posting_date,
      partyName: vouchers.party_name,
      itemName: voucherInventoryLines.item_name,
      hsnCode: voucherInventoryLines.hsn_code,
      gstRate: voucherInventoryLines.gst_rate,
      qty: voucherInventoryLines.qty,
      unitCode: voucherInventoryLines.unit_code,
      rate: voucherInventoryLines.rate,
      taxableAmount: voucherInventoryLines.taxable_amount,
    })
    .from(voucherInventoryLines)
    .innerJoin(vouchers, eq(vouchers.id, voucherInventoryLines.voucher_id))
    .where(
      effectiveEntityId
        ? and(
            eq(voucherInventoryLines.tenant_id, tenantId),
            eq(voucherInventoryLines.entity_id, effectiveEntityId),
            eq(vouchers.status, "POSTED")
          )
        : and(eq(voucherInventoryLines.tenant_id, tenantId), eq(vouchers.status, "POSTED"))
    )
    .orderBy(desc(vouchers.posting_date))
    .limit(400);

  // Batch-load matching HSN codes from PostgreSQL JSONB
  const allCandidateCodes = new Set<string>();
  for (const l of lines) {
    const d = extractCleanHsCode(l.hsnCode);
    if (d.length >= 2) {
      allCandidateCodes.add(d);
      if (d.length > 6) allCandidateCodes.add(d.slice(0, 6));
      if (d.length > 4) allCandidateCodes.add(d.slice(0, 4));
      allCandidateCodes.add(d.slice(0, 2));
    }
  }

  const hsnMap = new Map<string, { code: string; description: string; rate_history: HsnRateHistoryEntry[]; current_gst_rate: number; notification_no: string }>();
  if (allCandidateCodes.size > 0) {
    try {
      const codeArr = Array.from(allCandidateCodes).slice(0, 1000);
      const hRes = await db.execute(sql`
        SELECT code, description, current_gst_rate, notification_no, rate_history
        FROM hsn_master_jsonb
        WHERE code IN (${sql.join(codeArr.map((c) => sql`${c}`), sql`, `)})
      `);
      for (const r of (hRes.rows || []) as Array<Record<string, unknown>>) {
        const rh = Array.isArray(r.rate_history) ? (r.rate_history as HsnRateHistoryEntry[]) : [];
        hsnMap.set(String(r.code), {
          code: String(r.code),
          description: String(r.description || ""),
          rate_history: rh,
          current_gst_rate: Number(r.current_gst_rate || 0),
          notification_no: String(r.notification_no || ""),
        });
      }
    } catch {
      // hsn_master_jsonb unavailable
    }
  }

  const confirmations = await loadConfirmations(tenantId);
  const confirmedByFp = new Map(confirmations.map((c) => [c.fingerprint, c]));

  type ExceptionRow = {
    fingerprint: string;
    lineId: string;
    voucherId: string;
    voucherNo: string;
    voucherType: string;
    postingDate: string;
    partyName: string;
    itemName: string;
    hsnCode: string;
    billedGstRate: number;
    expectedGstRate: number;
    taxableAmount: number;
    taxDiffInr: number;
    issueType: "GST_RATE_MISMATCH" | "CESS_OR_THRESHOLD_ALERT" | "HSN_NAME_MISMATCH";
    severity: "HIGH" | "MEDIUM";
    reason: string;
    notificationNo: string;
    penaltyRiskNote: string;
    confirmed?: GstExceptionConfirmationRecord | null;
  };

  const openExceptions: ExceptionRow[] = [];
  const confirmedExceptions: ExceptionRow[] = [];

  const lookupHsn = (raw: string) => {
    const d = extractCleanHsCode(raw);
    for (const cand of [d, d.slice(0, 6), d.slice(0, 4), d.slice(0, 2)]) {
      if (cand.length >= 2 && hsnMap.has(cand)) return hsnMap.get(cand)!;
    }
    return null;
  };

  for (const l of lines) {
    const cleanHsn = extractCleanHsCode(l.hsnCode);
    if (cleanHsn.length < 2) continue;
    const billedRate = Number(l.gstRate || 0);
    const taxable = Math.abs(Number(l.taxableAmount || 0));
    const unitRate = Number(l.rate || 0) || (Number(l.qty || 0) > 0 ? taxable / Number(l.qty) : 0);
    const cond = evaluateConditionalHsnGstRule({
      hsnCode: cleanHsn,
      asOfDate: l.postingDate,
      unitPriceInr: unitRate,
      qty: Number(l.qty || 0),
      unitCode: l.unitCode,
    });
    const hsnRow = lookupHsn(cleanHsn);
    const eff = hsnRow
      ? resolveHsnRateAsOfDate(hsnRow.rate_history, l.postingDate, hsnRow.current_gst_rate, "2017-07-01", hsnRow.notification_no)
      : null;
    const expectedRate =
      cond.hasConditionalRule && cond.gstRateOverride !== undefined
        ? cond.gstRateOverride
        : eff?.gstRate ?? billedRate;
    const riskNote = "Potential Sec 50 interest (18% p.a.) & Sec 73/74 penalty if short-paid/misclassified.";

    const pushEx = (
      issueType: ExceptionRow["issueType"],
      severity: ExceptionRow["severity"],
      reason: string,
      notificationNo: string,
      taxDiffInr: number
    ) => {
      // Fingerprint binds voucher/line + date + hsn + billedRate + expectedRate so editing the bill re-opens the check automatically!
      const fingerprint = `${l.lineId}|${issueType}|${l.postingDate}|${cleanHsn}|${billedRate.toFixed(2)}|${expectedRate.toFixed(2)}`;
      const conf = confirmedByFp.get(fingerprint) || null;
      const ex: ExceptionRow = {
        fingerprint,
        lineId: l.lineId,
        voucherId: l.voucherId,
        voucherNo: l.voucherNo,
        voucherType: l.voucherType,
        postingDate: l.postingDate,
        partyName: l.partyName || "",
        itemName: l.itemName,
        hsnCode: cleanHsn,
        billedGstRate: billedRate,
        expectedGstRate: expectedRate,
        taxableAmount: Number(taxable.toFixed(2)),
        taxDiffInr: Number(taxDiffInr.toFixed(2)),
        issueType,
        severity,
        reason,
        notificationNo,
        penaltyRiskNote: riskNote,
        confirmed: conf,
      };
      if (conf) confirmedExceptions.push(ex);
      else openExceptions.push(ex);
    };

    if (eff && Math.abs(billedRate - expectedRate) > 0.01) {
      const diff = ((expectedRate - billedRate) * taxable) / 100;
      pushEx(
        "GST_RATE_MISMATCH",
        "HIGH",
        `Billed ${billedRate}% vs Govt HSN ${hsnRow?.code || cleanHsn} rate ${expectedRate}% as of ${l.postingDate}`,
        cond.notificationNo || eff.notificationNo,
        diff
      );
    }

    if (cond.hasConditionalRule && cond.auditAction === "CESS_REQUIRED") {
      pushEx(
        "CESS_OR_THRESHOLD_ALERT",
        "HIGH",
        cond.label,
        cond.notificationNo,
        cond.cessAmountPerBill || 0
      );
    }

    if (hsnRow && l.itemName.trim().length >= 3) {
      const match = computeItemHsnMatchPct(l.itemName, hsnRow.description);
      if (match.status === "MISMATCH") {
        pushEx(
          "HSN_NAME_MISMATCH",
          "MEDIUM",
          `Item↔HSN Match only ${match.pct}% against official description: "${hsnRow.description.slice(0, 90)}"`,
          hsnRow.notification_no,
          0
        );
      }
    }
  }

  // Task 10: Unified Exceptions Report sections (Documentation, Negative Stock, Incomplete Masters, Duplicates/GL)
  const entFilterSql = effectiveEntityId ? sql`AND entity_id = ${effectiveEntityId}::uuid` : sql``;
  const vEntFilterSql = effectiveEntityId ? sql`AND v.entity_id = ${effectiveEntityId}::uuid` : sql``;

  // Fetch sibling entities in this tenant to separate Inter-Company / Subsidiary transactions inside Documentation Exceptions
  const siblingEntitiesRes = await db
    .execute(
      sql`SELECT id, name, COALESCE(TRIM(UPPER(gstin)), '') AS gstin, COALESCE(TRIM(UPPER(pan)), '') AS pan FROM entities WHERE tenant_id = ${tenantId}::uuid`
    )
    .catch(() => ({ rows: [] }));
  const normEntName = (s: string) =>
    String(s || "")
      .toLowerCase()
      .replace(/\(.*?\)/g, " ")
      .replace(/\b(pvt\.?|private|ltd\.?|limited|llp|inc\.?|hq|non-?gst|gst|branch|unit)\b/g, " ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const siblingEntities = (
    Array.isArray(siblingEntitiesRes)
      ? siblingEntitiesRes
      : (siblingEntitiesRes as { rows?: Array<Record<string, unknown>> })?.rows ?? []
  ).map((e) => ({
    id: String(e.id || ""),
    name: String(e.name || ""),
    normName: normEntName(String(e.name || "")),
    gstin: String(e.gstin || "").toUpperCase().trim(),
    pan: String(e.pan || "").toUpperCase().trim(),
  }));
  const entNameById = new Map(siblingEntities.map((e) => [e.id, e.name]));

  const matchSisterEntity = (row: Record<string, unknown>) => {
    const ownEntId = String(row.entity_id || "");
    const gstin = String(row.party_gstin || "").toUpperCase().trim();
    const pan = gstin.length >= 12 ? gstin.slice(2, 12) : "";
    const pName = normEntName(String(row.party_name || ""));
    for (const ent of siblingEntities) {
      if (ent.id === ownEntId) continue;
      if (gstin.length === 15 && ent.gstin && ent.gstin === gstin) {
        return { entityId: ent.id, entityName: ent.name, reason: "GSTIN" as const };
      }
      if (pan.length === 10 && ent.pan && ent.pan === pan) {
        return { entityId: ent.id, entityName: ent.name, reason: "PAN" as const };
      }
      if (pName.length >= 4 && ent.normName.length >= 4 && (pName === ent.normName || pName.includes(ent.normName) || ent.normName.includes(pName))) {
        return { entityId: ent.id, entityName: ent.name, reason: "NAME" as const };
      }
    }
    return null;
  };

  const [docCountRes, docSampleRes, negCountRes, negSampleRes, masterCountRes, partySampleRes, itemHsnSampleRes, dupBillRes, unbalRes, invalidGstinRes, cash40a3Res, cash269stRes] = await Promise.all([
    db.execute(sql`SELECT COUNT(*)::int AS cnt FROM vouchers v WHERE v.tenant_id = ${tenantId}::uuid ${vEntFilterSql} AND v.status = 'POSTED' AND NOT EXISTS (SELECT 1 FROM voucher_attachments a WHERE a.voucher_id = v.id)`).catch(() => ({ rows: [{ cnt: 0 }] })),
    db.execute(sql`SELECT v.id, v.entity_id, v.voucher_number, v.voucher_type, v.posting_date, COALESCE(v.party_name,'') AS party_name, COALESCE(v.party_gstin,'') AS party_gstin, v.total_amount::float8 AS total_amount FROM vouchers v WHERE v.tenant_id = ${tenantId}::uuid ${vEntFilterSql} AND v.status = 'POSTED' AND v.voucher_type IN ('SALES','PURCHASE','EXPENSE','CREDIT_NOTE','DEBIT_NOTE') AND NOT EXISTS (SELECT 1 FROM voucher_attachments a WHERE a.voucher_id = v.id) ORDER BY v.total_amount DESC LIMIT 300`).catch(() => ({ rows: [] })),
    db.execute(sql`SELECT COUNT(*)::int AS cnt FROM inventory_items WHERE tenant_id = ${tenantId}::uuid ${entFilterSql} AND qty_on_hand < 0`).catch(() => ({ rows: [{ cnt: 0 }] })),
    db.execute(sql`SELECT id, name, COALESCE(sku,'') AS sku, COALESCE(hsn_code,'') AS hsn_code, qty_on_hand::float8 AS qty, unit FROM inventory_items WHERE tenant_id = ${tenantId}::uuid ${entFilterSql} AND qty_on_hand < 0 ORDER BY qty_on_hand ASC LIMIT 150`).catch(() => ({ rows: [] })),
    db.execute(sql`SELECT (SELECT COUNT(*)::int FROM party_profiles WHERE tenant_id = ${tenantId}::uuid ${entFilterSql} AND COALESCE(TRIM(gstin),'')='') AS no_gstin, (SELECT COUNT(*)::int FROM party_profiles WHERE tenant_id = ${tenantId}::uuid ${entFilterSql} AND COALESCE(TRIM(udyam_reg_no),'')='') AS no_msme, (SELECT COUNT(*)::int FROM party_profiles WHERE tenant_id = ${tenantId}::uuid ${entFilterSql} AND COALESCE(TRIM(pan),'')='') AS no_pan, (SELECT COUNT(*)::int FROM inventory_items WHERE tenant_id = ${tenantId}::uuid ${entFilterSql} AND COALESCE(TRIM(hsn_code),'')='') AS items_no_hsn`).catch(() => ({ rows: [{}] })),
    db.execute(sql`SELECT id, name, COALESCE(party_type,'') AS party_type, COALESCE(gstin,'') AS gstin, COALESCE(pan,'') AS pan, COALESCE(udyam_reg_no,'') AS udyam_reg_no FROM party_profiles WHERE tenant_id = ${tenantId}::uuid ${entFilterSql} AND (COALESCE(TRIM(gstin),'')='' OR COALESCE(TRIM(udyam_reg_no),'')='' OR COALESCE(TRIM(pan),'')='') ORDER BY name ASC LIMIT 150`).catch(() => ({ rows: [] })),
    db.execute(sql`SELECT id, name, COALESCE(sku,'') AS sku, unit FROM inventory_items WHERE tenant_id = ${tenantId}::uuid ${entFilterSql} AND COALESCE(TRIM(hsn_code),'')='' ORDER BY name ASC LIMIT 100`).catch(() => ({ rows: [] })),
    db.execute(sql`SELECT UPPER(TRIM(COALESCE(party_gstin,''))) AS gstin, UPPER(TRIM(COALESCE(supplier_invoice_no,''))) AS inv_no, COUNT(*)::int AS cnt, ARRAY_AGG(voucher_number ORDER BY posting_date) AS voucher_nos FROM vouchers WHERE tenant_id = ${tenantId}::uuid ${entFilterSql} AND status = 'POSTED' AND COALESCE(TRIM(party_gstin),'') <> '' AND COALESCE(TRIM(supplier_invoice_no),'') <> '' GROUP BY 1, 2 HAVING COUNT(*) > 1 ORDER BY cnt DESC LIMIT 50`).catch(() => ({ rows: [] })),
    db.execute(sql`SELECT COUNT(*)::int AS cnt FROM (SELECT jl.voucher_id FROM journal_lines jl INNER JOIN vouchers v ON v.id = jl.voucher_id WHERE v.tenant_id = ${tenantId}::uuid ${vEntFilterSql} GROUP BY jl.voucher_id HAVING ABS(SUM(jl.debit) - SUM(jl.credit)) > 0.05) u`).catch(() => ({ rows: [{ cnt: 0 }] })),
    db.execute(sql`SELECT id, voucher_number, voucher_type, posting_date, COALESCE(party_name,'') AS party_name, party_gstin, LENGTH(TRIM(party_gstin))::int AS len FROM vouchers WHERE tenant_id = ${tenantId}::uuid ${entFilterSql} AND status = 'POSTED' AND COALESCE(TRIM(party_gstin),'') <> '' AND LENGTH(TRIM(party_gstin)) <> 15 ORDER BY posting_date DESC LIMIT 50`).catch(() => ({ rows: [] })),
    db.execute(sql`SELECT COUNT(*)::int AS cnt, COALESCE(SUM(jl.credit),0)::float8 AS total_inr FROM journal_lines jl INNER JOIN vouchers v ON v.id = jl.voucher_id AND v.status = 'POSTED' INNER JOIN chart_of_accounts c ON c.id = jl.account_id WHERE v.tenant_id = ${tenantId}::uuid ${vEntFilterSql} AND (LOWER(COALESCE(c.sub_group,'')) LIKE '%cash%' OR LOWER(c.name) = 'cash') AND v.voucher_type IN ('EXPENSE','PAYMENT','PURCHASE') AND jl.credit > 10000`).catch(() => ({ rows: [{ cnt: 0, total_inr: 0 }] })),
    db.execute(sql`SELECT COUNT(*)::int AS cnt, COALESCE(SUM(jl.debit),0)::float8 AS total_inr FROM journal_lines jl INNER JOIN vouchers v ON v.id = jl.voucher_id AND v.status = 'POSTED' INNER JOIN chart_of_accounts c ON c.id = jl.account_id WHERE v.tenant_id = ${tenantId}::uuid ${vEntFilterSql} AND (LOWER(COALESCE(c.sub_group,'')) LIKE '%cash%' OR LOWER(c.name) = 'cash') AND v.voucher_type IN ('RECEIPT','SALES') AND jl.debit >= 200000`).catch(() => ({ rows: [{ cnt: 0, total_inr: 0 }] })),
  ]);

  const rowsOf = (r: unknown): Array<Record<string, unknown>> =>
    Array.isArray(r) ? (r as Array<Record<string, unknown>>) : (r as { rows?: Array<Record<string, unknown>> })?.rows ?? [];
  const mCnt = rowsOf(masterCountRes)[0] || {};
  const allDocSamples = rowsOf(docSampleRes);
  const externalDocSamples: Array<Record<string, unknown>> = [];
  const intercompanyDocSamples: Array<Record<string, unknown>> = [];
  for (const row of allDocSamples) {
    const sister = matchSisterEntity(row);
    const enriched = {
      ...row,
      own_entity_name: entNameById.get(String(row.entity_id || "")) || "",
      ...(sister
        ? {
            sister_entity_id: sister.entityId,
            sister_entity_name: sister.entityName,
            intercompany_match_basis: sister.reason,
          }
        : {}),
    };
    if (sister) intercompanyDocSamples.push(enriched);
    else externalDocSamples.push(enriched);
  }

  return NextResponse.json({
    ok: true,
    scannedLines: lines.length,
    openCount: openExceptions.length,
    confirmedCount: confirmedExceptions.length,
    openExceptions,
    confirmedExceptions,
    unifiedExceptions: {
      documentation: {
        missingAttachmentCount: Number(rowsOf(docCountRes)[0]?.cnt || 0),
        externalCount: externalDocSamples.length,
        intercompanyCount: intercompanyDocSamples.length,
        samples: externalDocSamples.slice(0, 120),
        externalSamples: externalDocSamples.slice(0, 120),
        intercompanySamples: intercompanyDocSamples.slice(0, 120),
      },
      negativeStock: {
        negativeItemCount: Number(rowsOf(negCountRes)[0]?.cnt || 0),
        samples: rowsOf(negSampleRes),
      },
      incompleteMasters: {
        partyNoGstinCount: Number(mCnt.no_gstin || 0),
        partyNoMsmeCount: Number(mCnt.no_msme || 0),
        partyNoPanCount: Number(mCnt.no_pan || 0),
        itemsNoHsnCount: Number(mCnt.items_no_hsn || 0),
        partySamples: rowsOf(partySampleRes),
        itemNoHsnSamples: rowsOf(itemHsnSampleRes),
      },
      otherAudit: {
        unbalancedVoucherCount: Number(rowsOf(unbalRes)[0]?.cnt || 0),
        duplicateBills: rowsOf(dupBillRes),
        invalidGstinVouchers: rowsOf(invalidGstinRes),
        cash40a3Count: Number(rowsOf(cash40a3Res)[0]?.cnt || 0),
        cash40a3Inr: Number(Number(rowsOf(cash40a3Res)[0]?.total_inr || 0).toFixed(2)),
        cash269stCount: Number(rowsOf(cash269stRes)[0]?.cnt || 0),
        cash269stInr: Number(Number(rowsOf(cash269stRes)[0]?.total_inr || 0).toFixed(2)),
      },
    },
  });
}

const confirmSchema = z.object({
  tenantId: z.string().uuid(),
  fingerprint: z.string().min(5).max(300),
  voucherId: z.string().uuid(),
  lineId: z.string().uuid(),
  voucherNo: z.string().max(80),
  issueType: z.string().max(40),
  remarks: z.string().min(5, "Verification remarks must be at least 5 characters.").max(500),
});

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = confirmSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canPost) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const key = confirmationKey(d.tenantId);
  const record: GstExceptionConfirmationRecord = {
    fingerprint: d.fingerprint,
    voucherId: d.voucherId,
    lineId: d.lineId,
    voucherNo: d.voucherNo,
    issueType: d.issueType,
    remarks: d.remarks.trim(),
    confirmedBy: user.email || user.id,
    confirmedAt: new Date().toISOString(),
  };

  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    const [row] = await tx.select().from(mlModelRegistry).where(eq(mlModelRegistry.model_key, key)).limit(1);
    const prev = ((row?.parameters_jsonb as { items?: GstExceptionConfirmationRecord[] } | null)?.items || []).filter(
      (x) => x.fingerprint !== record.fingerprint
    );
    const nextPayload = { items: [record, ...prev].slice(0, 1000) };
    if (row) {
      await tx
        .update(mlModelRegistry)
        .set({
          parameters_json: JSON.stringify(nextPayload),
          parameters_jsonb: nextPayload,
          samples_trained: nextPayload.items.length,
          last_tuned_at: new Date(),
        })
        .where(eq(mlModelRegistry.id, row.id));
    } else {
      await tx.insert(mlModelRegistry).values({
        model_key: key,
        parameters_json: JSON.stringify(nextPayload),
        parameters_jsonb: nextPayload,
        samples_trained: 1,
        last_tuned_at: new Date(),
        tuning_window: "GST_EXCEPTION_MAKER_CHECKER",
      });
    }
  });

  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    actorUserId: user.id,
    actorEmail: user.email,
    action: "GST_EXCEPTION_CONFIRMED",
    resourceType: "VOUCHER_INVENTORY_LINE",
    resourceId: d.lineId,
    summary: `Verified GST exception (${d.issueType}) on ${d.voucherNo}: ${d.remarks.trim()}`,
    after: record as unknown as Record<string, unknown>,
  });

  return NextResponse.json({ ok: true, confirmation: record }, { status: 201 });
}
