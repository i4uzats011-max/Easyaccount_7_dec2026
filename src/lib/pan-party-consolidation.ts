import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  billAllocations,
  chartOfAccounts,
  db,
  entities,
  gstinDirectoryCache,
  partyProfiles,
  vouchers,
} from "@/db";
import { ensureErpSchemaReady } from "@/lib/accounting";
import { extractPanFromGstin, resolvePanFromInputs } from "@/lib/gstin-utils";
import {
  FULL_GSTIN_REGEX,
  classifySameGstinCluster,
  type GstinMatchCluster,
  type GstinNameVariantInput,
} from "@/lib/same-gstin-matcher";
import {
  computeFifoPurchaseDischarge,
  type FifoDischargeSummary,
} from "@/lib/fifo-payment-discharge";

export type FinancialDecisionSignal =
  | "STOP_HOLD_EXPOSURE"
  | "CAUTION_180_DAY_ITC"
  | "MULTI_SUBSIDIARY_WATCH"
  | "CLEAR_TO_DEAL";

export interface PanSubsidiarySlice {
  entityId: string;
  entityName: string;
  companyCode: string;
  partyLedgerNames: string[];
  gstins: string[];
  openingBalance: number;
  salesTotal: number;
  purchaseTotal: number;
  receiptTotal: number;
  paymentTotal: number;
  journalDebit: number;
  journalCredit: number;
  netBalance: number; // +ve = Receivable (Dr), -ve = Payable (Cr)
  voucherCount: number;
  lastTxnDate: string;
  creditLimit: number;
  creditStatus: string;
  overdue90Amount: number;
  overdue180PurchaseRisk: number;
}

export interface ConsolidatedPanPartyRow {
  groupKey: string;
  pan: string;
  matchMethod: "PAN_GSTIN" | "UNREGISTERED_NAME";
  canonicalName: string;
  gstins: string[];
  ledgerAliases: string[];
  subsidiaryCount: number;
  subsidiaries: PanSubsidiarySlice[];
  totalOpeningBalance: number;
  totalSales: number;
  totalPurchases: number;
  totalReceipts: number;
  totalPayments: number;
  combinedNetBalance: number; // +ve = Group Receivable (Dr), -ve = Group Payable (Cr)
  combinedCreditLimit: number;
  totalVouchers: number;
  lastTxnDate: string;
  overdue90Total: number;
  overdue180PurchaseRiskTotal: number;
  decisionSignal: FinancialDecisionSignal;
  decisionLabel: string;
  decisionReason: string;
}

export interface PanPartyStatementEntry {
  voucherId: string;
  entityId: string;
  entityName: string;
  companyCode: string;
  voucherNumber: string;
  voucherType: string;
  postingDate: string;
  supplierInvoiceNo?: string;
  supplierInvoiceDate?: string;
  partyNameInSub: string;
  partyGstin: string;
  debit: number;
  credit: number;
  gstAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  isImport?: boolean;
  isRcm?: boolean;
  isEligibleForItc?: boolean;
  isItcReversed?: boolean;
  runningBalance: number;
  narration: string;
}

export interface PanGstinBreakdownSlice {
  gstin: string; // 15-char GSTIN or "UNREGISTERED"
  voucherCount: number;
  totalDebit: number;
  totalCredit: number;
  netBalance: number;
}

function normalizeUnregisteredPartyKey(name: string): string {
  return name
    .toUpperCase()
    .replace(/\b(PVT|PRIVATE|LTD|LIMITED|INC|CO|COMPANY|LLP|TRADERS|OVERSEAS|INTERNATIONAL|ENTERPRISES)\b/g, " ")
    .replace(/[^A-Z0-9]/g, "")
    .trim();
}

export async function computePanConsolidatedPartyLedgers(
  tenantId: string,
  opts?: {
    search?: string;
    onlyMultiSubsidiary?: boolean;
    entityId?: string | null;
    limit?: number;
  }
): Promise<{
  tenantId: string;
  totalPartiesConsolidated: number;
  panMatchedGroups: number;
  multiSubsidiaryPartiesCount: number;
  totalGroupReceivable: number;
  totalGroupPayable: number;
  rows: ConsolidatedPanPartyRow[];
}> {
  await ensureErpSchemaReady();

  const scopedEntityId = opts?.entityId && opts.entityId !== "ALL" ? opts.entityId : null;
  const [entityList, profileList, partyCoaList, vchAggRes, jlAggRes, billAgingRes] =
    await Promise.all([
      db
        .select()
        .from(entities)
        .where(
          scopedEntityId
            ? and(eq(entities.tenant_id, tenantId), eq(entities.id, scopedEntityId))
            : eq(entities.tenant_id, tenantId)
        ),
      db
        .select()
        .from(partyProfiles)
        .where(
          scopedEntityId
            ? and(eq(partyProfiles.tenant_id, tenantId), eq(partyProfiles.entity_id, scopedEntityId))
            : eq(partyProfiles.tenant_id, tenantId)
        ),
      db
        .select({
          entityId: chartOfAccounts.entity_id,
          name: chartOfAccounts.name,
          subGroup: chartOfAccounts.sub_group,
          parentGroup: chartOfAccounts.parent_group_name,
          openingBalance: chartOfAccounts.opening_balance,
          openingType: chartOfAccounts.opening_balance_type,
        })
        .from(chartOfAccounts)
        .where(
          scopedEntityId
            ? and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, scopedEntityId))
            : eq(chartOfAccounts.tenant_id, tenantId)
        ),
      db.execute(sql`
        SELECT
          v.entity_id,
          lower(trim(v.party_name)) AS party_key,
          MAX(trim(v.party_name)) AS sample_name,
          ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(upper(trim(v.party_gstin)), '')), NULL) AS gstins,
          COUNT(*)::int AS voucher_count,
          COALESCE(SUM(CASE WHEN v.voucher_type = 'SALES' THEN v.total_amount::numeric ELSE 0 END), 0)::float8 AS sales_total,
          COALESCE(SUM(CASE WHEN v.voucher_type = 'CREDIT_NOTE' THEN v.total_amount::numeric ELSE 0 END), 0)::float8 AS cn_total,
          COALESCE(SUM(CASE WHEN v.voucher_type IN ('PURCHASE', 'EXPENSE') THEN v.total_amount::numeric ELSE 0 END), 0)::float8 AS purchase_total,
          COALESCE(SUM(CASE WHEN v.voucher_type = 'DEBIT_NOTE' AND COALESCE(v.voucher_sub_type, '') NOT ILIKE '%UPWARD_PRICE_REVISION_SALES%' THEN v.total_amount::numeric ELSE 0 END), 0)::float8 AS dn_inward_total,
          COALESCE(SUM(CASE WHEN v.voucher_type = 'DEBIT_NOTE' AND COALESCE(v.voucher_sub_type, '') ILIKE '%UPWARD_PRICE_REVISION_SALES%' THEN v.total_amount::numeric ELSE 0 END), 0)::float8 AS dn_outward_total,
          COALESCE(SUM(CASE WHEN v.voucher_type = 'RECEIPT' THEN v.total_amount::numeric ELSE 0 END), 0)::float8 AS receipt_total,
          COALESCE(SUM(CASE WHEN v.voucher_type = 'PAYMENT' THEN v.total_amount::numeric ELSE 0 END), 0)::float8 AS payment_total,
          MAX(v.posting_date) AS last_txn_date
        FROM vouchers v
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND trim(coalesce(v.party_name, '')) <> ''
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
        GROUP BY v.entity_id, lower(trim(v.party_name))
      `),
      db.execute(sql`
        SELECT
          v.entity_id,
          lower(trim(coa.name)) AS ledger_key,
          MAX(trim(coa.name)) AS ledger_name,
          COALESCE(SUM(jl.debit::numeric), 0)::float8 AS total_dr,
          COALESCE(SUM(jl.credit::numeric), 0)::float8 AS total_cr
        FROM journal_lines jl
        JOIN vouchers v ON v.id = jl.voucher_id
        JOIN chart_of_accounts coa ON coa.id = jl.account_id
        WHERE jl.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND (
            jl.is_party_ledger = true
            OR coa.sub_group ILIKE '%debtor%'
            OR coa.sub_group ILIKE '%creditor%'
            OR coa.parent_group_name ILIKE '%debtor%'
            OR coa.parent_group_name ILIKE '%creditor%'
            OR (trim(coalesce(v.party_name, '')) <> '' AND lower(trim(coa.name)) = lower(trim(v.party_name)))
          )
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
        GROUP BY v.entity_id, lower(trim(coa.name))
      `),
      db.execute(sql`
        SELECT
          v.entity_id,
          lower(trim(v.party_name)) AS party_key,
          COALESCE(SUM(CASE
            WHEN v.voucher_type = 'SALES'
              AND COALESCE(v.paid_amount, 0) < v.total_amount
              AND v.posting_date <= to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '90 days', 'YYYY-MM-DD')
            THEN (v.total_amount - COALESCE(v.paid_amount, 0))::numeric ELSE 0 END), 0)::float8 AS overdue_90_sales,
          COALESCE(SUM(CASE
            WHEN v.voucher_type = 'PURCHASE'
              AND v.gst_amount > 0
              AND COALESCE(v.paid_amount, 0) < v.total_amount
              AND v.posting_date <= to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '180 days', 'YYYY-MM-DD')
            THEN (v.total_amount - COALESCE(v.paid_amount, 0))::numeric ELSE 0 END), 0)::float8 AS overdue_180_purchase
        FROM vouchers v
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND COALESCE(v.payment_status, 'OPEN') <> 'PAID'
          AND trim(coalesce(v.party_name, '')) <> ''
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
        GROUP BY v.entity_id, lower(trim(v.party_name))
      `),
    ]);

  const entityMap = new Map(entityList.map((e) => [e.id, e]));

  // Map (entityId::partyKey) -> profile & COA opening balance
  const profileByEntityParty = new Map<string, (typeof profileList)[number]>();
  for (const p of profileList) {
    if (!p.entity_id) continue;
    const k = `${p.entity_id}::${p.name.trim().toLowerCase()}`;
    if (!profileByEntityParty.has(k)) profileByEntityParty.set(k, p);
  }

  const openingByEntityParty = new Map<string, { name: string; signedOpening: number; isPartyGroup: boolean }>();
  for (const c of partyCoaList) {
    if (!c.entityId) continue;
    const isPartyGroup = /debtor|creditor/i.test(`${c.subGroup} ${c.parentGroup}`);
    const k = `${c.entityId}::${c.name.trim().toLowerCase()}`;
    const amt = Math.abs(Number(c.openingBalance || 0));
    const signed = c.openingType === "CR" ? -amt : amt;
    openingByEntityParty.set(k, { name: c.name.trim(), signedOpening: signed, isPartyGroup });
  }

  const journalByEntityParty = new Map<string, { ledgerName: string; dr: number; cr: number }>();
  for (const r of (jlAggRes.rows ?? []) as Array<Record<string, unknown>>) {
    const eid = String(r.entity_id || "");
    const lk = String(r.ledger_key || "");
    if (!eid || !lk) continue;
    journalByEntityParty.set(`${eid}::${lk}`, {
      ledgerName: String(r.ledger_name || lk),
      dr: Number(r.total_dr || 0),
      cr: Number(r.total_cr || 0),
    });
  }

  const agingByEntityParty = new Map<string, { overdue90: number; overdue180Purch: number }>();
  for (const r of (billAgingRes.rows ?? []) as Array<Record<string, unknown>>) {
    const eid = String(r.entity_id || "");
    const pk = String(r.party_key || "");
    if (!eid || !pk) continue;
    agingByEntityParty.set(`${eid}::${pk}`, {
      overdue90: Number(r.overdue_90_sales || 0),
      overdue180Purch: Number(r.overdue_180_purchase || 0),
    });
  }

  const vchByEntityParty = new Map<string, Record<string, unknown>>();
  for (const r of (vchAggRes.rows ?? []) as Array<Record<string, unknown>>) {
    const eid = String(r.entity_id || "");
    const pk = String(r.party_key || "");
    if (!eid || !pk) continue;
    vchByEntityParty.set(`${eid}::${pk}`, r);
  }

  // Collect all unique (entityId::partyKey) across profiles, vouchers, and party journals
  const allEntityPartyKeys = new Set<string>([
    ...profileByEntityParty.keys(),
    ...vchByEntityParty.keys(),
  ]);
  for (const [k, op] of openingByEntityParty.entries()) {
    if (op.isPartyGroup && (op.signedOpening !== 0 || journalByEntityParty.has(k))) {
      allEntityPartyKeys.add(k);
    }
  }

  type GroupAccumulator = {
    groupKey: string;
    pan: string;
    matchMethod: "PAN_GSTIN" | "UNREGISTERED_NAME";
    canonicalName: string;
    gstins: Set<string>;
    ledgerAliases: Set<string>;
    byEntity: Map<string, PanSubsidiarySlice>;
  };

  const groups = new Map<string, GroupAccumulator>();

  for (const compositeKey of allEntityPartyKeys) {
    const [eid, partyKey] = compositeKey.split("::");
    const ent = entityMap.get(eid);
    if (!ent) continue;

    const prof = profileByEntityParty.get(compositeKey);
    const vAgg = vchByEntityParty.get(compositeKey);
    const jlAgg = journalByEntityParty.get(compositeKey);
    const openMeta = openingByEntityParty.get(compositeKey);
    const aging = agingByEntityParty.get(compositeKey);

    const displayName =
      prof?.name?.trim() ||
      (vAgg ? String(vAgg.sample_name || "").trim() : "") ||
      jlAgg?.ledgerName ||
      openMeta?.name ||
      partyKey;
    if (!displayName) continue;

    const vchGstins = Array.isArray(vAgg?.gstins)
      ? (vAgg.gstins as unknown[]).map((g) => String(g || "").trim().toUpperCase()).filter(Boolean)
      : [];
    const profGstin = (prof?.gstin || "").trim().toUpperCase();
    const allGstins = Array.from(new Set([profGstin, ...vchGstins].filter((g) => g.length >= 12)));

    let resolvedPan = resolvePanFromInputs(prof?.pan, allGstins[0]);
    if (!resolvedPan) {
      for (const g of allGstins) {
        resolvedPan = extractPanFromGstin(g);
        if (resolvedPan) break;
      }
    }

    const hasValidPan = /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(resolvedPan);
    const groupKey = hasValidPan
      ? `PAN:${resolvedPan}`
      : `NAME:${normalizeUnregisteredPartyKey(displayName) || partyKey.toUpperCase()}`;

    const acc = groups.get(groupKey) ?? {
      groupKey,
      pan: hasValidPan ? resolvedPan : "",
      matchMethod: hasValidPan ? "PAN_GSTIN" : "UNREGISTERED_NAME",
      canonicalName: displayName,
      gstins: new Set<string>(),
      ledgerAliases: new Set<string>(),
      byEntity: new Map<string, PanSubsidiarySlice>(),
    };

    if (displayName.length > acc.canonicalName.length && !acc.canonicalName.includes("(")) {
      acc.canonicalName = displayName;
    }
    acc.ledgerAliases.add(displayName);
    for (const g of allGstins) acc.gstins.add(g);

    const opening = openMeta?.signedOpening ?? 0;
    const dr = jlAgg?.dr ?? 0;
    const cr = jlAgg?.cr ?? 0;
    const salesNet = Number(vAgg?.sales_total || 0) + Number(vAgg?.dn_outward_total || 0) - Number(vAgg?.cn_total || 0);
    const purchNet = Number(vAgg?.purchase_total || 0) - Number(vAgg?.dn_inward_total || 0);
    const recTotal = Number(vAgg?.receipt_total || 0);
    const payTotal = Number(vAgg?.payment_total || 0);

    // Prefer true double-entry closing balance (Opening + Dr - Cr); fallback to voucher difference if no journal lines
    const hasAccountingMovement = dr > 0 || cr > 0 || opening !== 0;
    const netBalance = hasAccountingMovement
      ? Number((opening + dr - cr).toFixed(2))
      : Number((salesNet - purchNet - recTotal + payTotal).toFixed(2));

    const existingSlice = acc.byEntity.get(eid) ?? {
      entityId: eid,
      entityName: ent.name,
      companyCode: ent.company_code,
      partyLedgerNames: [],
      gstins: [],
      openingBalance: 0,
      salesTotal: 0,
      purchaseTotal: 0,
      receiptTotal: 0,
      paymentTotal: 0,
      journalDebit: 0,
      journalCredit: 0,
      netBalance: 0,
      voucherCount: 0,
      lastTxnDate: "",
      creditLimit: 0,
      creditStatus: "ACTIVE",
      overdue90Amount: 0,
      overdue180PurchaseRisk: 0,
    };

    if (!existingSlice.partyLedgerNames.includes(displayName)) {
      existingSlice.partyLedgerNames.push(displayName);
    }
    for (const g of allGstins) {
      if (!existingSlice.gstins.includes(g)) existingSlice.gstins.push(g);
    }
    existingSlice.openingBalance = Number((existingSlice.openingBalance + opening).toFixed(2));
    existingSlice.salesTotal = Number((existingSlice.salesTotal + salesNet).toFixed(2));
    existingSlice.purchaseTotal = Number((existingSlice.purchaseTotal + purchNet).toFixed(2));
    existingSlice.receiptTotal = Number((existingSlice.receiptTotal + recTotal).toFixed(2));
    existingSlice.paymentTotal = Number((existingSlice.paymentTotal + payTotal).toFixed(2));
    existingSlice.journalDebit = Number((existingSlice.journalDebit + dr).toFixed(2));
    existingSlice.journalCredit = Number((existingSlice.journalCredit + cr).toFixed(2));
    existingSlice.netBalance = Number((existingSlice.netBalance + netBalance).toFixed(2));
    existingSlice.voucherCount += Number(vAgg?.voucher_count || 0);
    const lDate = String(vAgg?.last_txn_date || "");
    if (lDate && (!existingSlice.lastTxnDate || lDate > existingSlice.lastTxnDate)) {
      existingSlice.lastTxnDate = lDate;
    }
    existingSlice.creditLimit += Number(prof?.credit_limit || 0);
    if (prof?.credit_status === "BLOCKED" || prof?.credit_status === "HOLD") {
      existingSlice.creditStatus = prof.credit_status;
    }
    existingSlice.overdue90Amount = Number(
      (existingSlice.overdue90Amount + (aging?.overdue90 || 0)).toFixed(2)
    );
    existingSlice.overdue180PurchaseRisk = Number(
      (existingSlice.overdue180PurchaseRisk + (aging?.overdue180Purch || 0)).toFixed(2)
    );

    acc.byEntity.set(eid, existingSlice);
    groups.set(groupKey, acc);
  }

  let allRows: ConsolidatedPanPartyRow[] = Array.from(groups.values()).map((g) => {
    const subs = Array.from(g.byEntity.values()).sort(
      (a, b) => Math.abs(b.netBalance) - Math.abs(a.netBalance)
    );
    const totalOpeningBalance = Number(subs.reduce((s, x) => s + x.openingBalance, 0).toFixed(2));
    const totalSales = Number(subs.reduce((s, x) => s + x.salesTotal, 0).toFixed(2));
    const totalPurchases = Number(subs.reduce((s, x) => s + x.purchaseTotal, 0).toFixed(2));
    const totalReceipts = Number(subs.reduce((s, x) => s + x.receiptTotal, 0).toFixed(2));
    const totalPayments = Number(subs.reduce((s, x) => s + x.paymentTotal, 0).toFixed(2));
    const combinedNetBalance = Number(subs.reduce((s, x) => s + x.netBalance, 0).toFixed(2));
    const combinedCreditLimit = Number(subs.reduce((s, x) => s + x.creditLimit, 0).toFixed(2));
    const totalVouchers = subs.reduce((s, x) => s + x.voucherCount, 0);
    const overdue90Total = Number(subs.reduce((s, x) => s + x.overdue90Amount, 0).toFixed(2));
    const overdue180PurchaseRiskTotal = Number(
      subs.reduce((s, x) => s + x.overdue180PurchaseRisk, 0).toFixed(2)
    );
    const lastTxnDate = subs.reduce((m, x) => (x.lastTxnDate > m ? x.lastTxnDate : m), "");

    const hasHoldOrBlock = subs.some((s) => s.creditStatus === "BLOCKED" || s.creditStatus === "HOLD");
    const overCreditLimit = combinedCreditLimit > 0 && combinedNetBalance > combinedCreditLimit;

    let decisionSignal: FinancialDecisionSignal = "CLEAR_TO_DEAL";
    let decisionLabel = "Clear / Healthy";
    let decisionReason = "Within group credit limits with no >90d overdue or 180-day ITC risk.";

    if (hasHoldOrBlock || overCreditLimit || overdue90Total > 100000) {
      decisionSignal = "STOP_HOLD_EXPOSURE";
      decisionLabel = "Hold / High Exposure";
      decisionReason = hasHoldOrBlock
        ? "Party flagged HOLD/BLOCKED in at least one subsidiary."
        : overCreditLimit
          ? `Group receivable ₹${combinedNetBalance.toLocaleString("en-IN")} exceeds combined credit limit ₹${combinedCreditLimit.toLocaleString("en-IN")}.`
          : `₹${overdue90Total.toLocaleString("en-IN")} overdue >90 days across subsidiaries.`;
    } else if (overdue180PurchaseRiskTotal > 0) {
      decisionSignal = "CAUTION_180_DAY_ITC";
      decisionLabel = "180-Day ITC Risk";
      decisionReason = `₹${overdue180PurchaseRiskTotal.toLocaleString("en-IN")} purchase unpaid >180 days (CGST Sec 16(2) Rule 37 reversal risk).`;
    } else if (subs.length >= 2 && Math.abs(combinedNetBalance) >= 200000) {
      decisionSignal = "MULTI_SUBSIDIARY_WATCH";
      decisionLabel = `Multi-Co Active (${subs.length})`;
      decisionReason = `Active across ${subs.length} subsidiaries — review combined Dr/Cr exposure before new deal.`;
    } else if (subs.length >= 2) {
      decisionLabel = `Multi-Co (${subs.length})`;
      decisionReason = `Matched across ${subs.length} subsidiaries cleanly; net balance within safe range.`;
    }

    return {
      groupKey: g.groupKey,
      pan: g.pan,
      matchMethod: g.matchMethod,
      canonicalName: g.canonicalName,
      gstins: Array.from(g.gstins),
      ledgerAliases: Array.from(g.ledgerAliases),
      subsidiaryCount: subs.length,
      subsidiaries: subs,
      totalOpeningBalance,
      totalSales,
      totalPurchases,
      totalReceipts,
      totalPayments,
      combinedNetBalance,
      combinedCreditLimit,
      totalVouchers,
      lastTxnDate,
      overdue90Total,
      overdue180PurchaseRiskTotal,
      decisionSignal,
      decisionLabel,
      decisionReason,
    };
  });

  const panMatchedGroups = allRows.filter((r) => r.matchMethod === "PAN_GSTIN").length;
  const multiSubsidiaryPartiesCount = allRows.filter((r) => r.subsidiaryCount >= 2).length;
  const totalGroupReceivable = Number(
    allRows.filter((r) => r.combinedNetBalance > 0).reduce((s, r) => s + r.combinedNetBalance, 0).toFixed(2)
  );
  const totalGroupPayable = Number(
    allRows.filter((r) => r.combinedNetBalance < 0).reduce((s, r) => s + Math.abs(r.combinedNetBalance), 0).toFixed(2)
  );

  if (opts?.onlyMultiSubsidiary) {
    allRows = allRows.filter((r) => r.subsidiaryCount >= 2);
  }
  const q = (opts?.search || "").trim().toLowerCase();
  if (q) {
    allRows = allRows.filter(
      (r) =>
        r.pan.toLowerCase().includes(q) ||
        r.canonicalName.toLowerCase().includes(q) ||
        r.gstins.some((g) => g.toLowerCase().includes(q)) ||
        r.ledgerAliases.some((a) => a.toLowerCase().includes(q)) ||
        r.subsidiaries.some((s) => s.entityName.toLowerCase().includes(q) || s.companyCode.toLowerCase().includes(q))
    );
  }

  allRows.sort((a, b) => {
    if (b.subsidiaryCount !== a.subsidiaryCount) return b.subsidiaryCount - a.subsidiaryCount;
    return Math.abs(b.combinedNetBalance) - Math.abs(a.combinedNetBalance);
  });

  const maxLimit = Math.min(1000, Math.max(10, opts?.limit ?? 200));

  return {
    tenantId,
    totalPartiesConsolidated: allRows.length,
    panMatchedGroups,
    multiSubsidiaryPartiesCount,
    totalGroupReceivable,
    totalGroupPayable,
    rows: allRows.slice(0, maxLimit),
  };
}

export async function getPanPartyLedgerStatement(
  tenantId: string,
  opts: {
    pan?: string;
    groupKey?: string;
    partyName?: string;
    gstin?: string;
    entityId?: string | null;
    preMatchedRow?: ConsolidatedPanPartyRow;
  }
): Promise<{
  groupKey: string;
  pan: string;
  canonicalName: string;
  gstins: string[];
  gstinFilter: string;
  gstinBreakdown: PanGstinBreakdownSlice[];
  subsidiaries: PanSubsidiarySlice[];
  openingBalance: number;
  closingBalance: number;
  fifoDischarge: FifoDischargeSummary;
  entries: PanPartyStatementEntry[];
} | null> {
  const cleanPan = (opts.pan || "").trim().toUpperCase();
  const targetKey = opts.groupKey || (cleanPan ? `PAN:${cleanPan}` : "");

  let matched = opts.preMatchedRow;
  if (!matched) {
    const summary = await computePanConsolidatedPartyLedgers(tenantId, {
      search: cleanPan || opts.partyName || "",
      entityId: opts.entityId,
      limit: 50,
    });

    matched =
      summary.rows.find((r) => (targetKey ? r.groupKey === targetKey : false)) ??
      summary.rows.find(
        (r) => opts.partyName && r.ledgerAliases.some((a) => a.toLowerCase() === opts.partyName!.trim().toLowerCase())
      ) ??
      summary.rows[0];
  }

  if (!matched) return null;

  const entityIds = matched.subsidiaries.map((s) => s.entityId);
  const aliasLowers = Array.from(
    new Set(matched.ledgerAliases.map((a) => a.trim().toLowerCase()).filter(Boolean))
  );

  if (entityIds.length === 0 || aliasLowers.length === 0) {
    return {
      groupKey: matched.groupKey,
      pan: matched.pan,
      canonicalName: matched.canonicalName,
      gstins: matched.gstins,
      gstinFilter: (opts.gstin || "ALL").trim().toUpperCase() || "ALL",
      gstinBreakdown: [],
      subsidiaries: matched.subsidiaries,
      openingBalance: matched.totalOpeningBalance,
      closingBalance: matched.combinedNetBalance,
      fifoDischarge: computeFifoPurchaseDischarge([], {
        openingDebitAdvance: matched.totalOpeningBalance > 0 ? matched.totalOpeningBalance : 0,
      }),
      entries: [],
    };
  }

  const entMap = new Map(matched.subsidiaries.map((s) => [s.entityId, s]));

  // Pull chronological voucher/journal rows across ALL matched subsidiaries
  const stmtRes = await db.execute(sql`
    SELECT
      v.id AS voucher_id,
      v.entity_id,
      v.voucher_number,
      v.voucher_type,
      v.posting_date,
      v.supplier_invoice_no,
      v.supplier_invoice_date,
      v.party_name,
      v.party_gstin,
      v.narration,
      COALESCE(v.gst_amount::numeric, 0)::float8 AS gst_amount,
      COALESCE(v.cgst_amount::numeric, 0)::float8 AS cgst_amount,
      COALESCE(v.sgst_amount::numeric, 0)::float8 AS sgst_amount,
      COALESCE(v.igst_amount::numeric, 0)::float8 AS igst_amount,
      COALESCE(v.is_import, false) AS is_import,
      COALESCE(v.is_rcm, false) AS is_rcm,
      COALESCE(v.is_eligible_for_itc, true) AS is_eligible_for_itc,
      COALESCE(v.is_itc_reversed, false) AS is_itc_reversed,
      COALESCE(SUM(jl.debit::numeric), 0)::float8 AS dr_amt,
      COALESCE(SUM(jl.credit::numeric), 0)::float8 AS cr_amt
    FROM vouchers v
    JOIN journal_lines jl ON jl.voucher_id = v.id
    JOIN chart_of_accounts coa ON coa.id = jl.account_id
    WHERE v.tenant_id = ${tenantId}::uuid
      AND v.status = 'POSTED'
      AND v.entity_id IN (${sql.join(entityIds.map((id) => sql`${id}::uuid`), sql`, `)})
      AND lower(trim(coa.name)) IN (${sql.join(aliasLowers.map((a) => sql`${a}`), sql`, `)})
    GROUP BY
      v.id, v.entity_id, v.voucher_number, v.voucher_type, v.posting_date,
      v.supplier_invoice_no, v.supplier_invoice_date, v.party_name, v.party_gstin, v.narration,
      v.gst_amount, v.cgst_amount, v.sgst_amount, v.igst_amount,
      v.is_import, v.is_rcm, v.is_eligible_for_itc, v.is_itc_reversed
    ORDER BY v.posting_date ASC, v.created_at ASC
    LIMIT 5000
  `);

  let running = matched.totalOpeningBalance;
  const gstinMap = new Map<string, PanGstinBreakdownSlice>();
  const allEntries: PanPartyStatementEntry[] = ((stmtRes.rows ?? []) as Array<Record<string, unknown>>).map(
    (r) => {
      const dr = Number(r.dr_amt || 0);
      const cr = Number(r.cr_amt || 0);
      running = Number((running + dr - cr).toFixed(2));
      const ent = entMap.get(String(r.entity_id || ""));
      const cleanGstin = String(r.party_gstin || "").trim().toUpperCase();
      const gKey = cleanGstin || "UNREGISTERED";
      const curSlice = gstinMap.get(gKey) ?? {
        gstin: gKey,
        voucherCount: 0,
        totalDebit: 0,
        totalCredit: 0,
        netBalance: 0,
      };
      curSlice.voucherCount += 1;
      curSlice.totalDebit = Number((curSlice.totalDebit + dr).toFixed(2));
      curSlice.totalCredit = Number((curSlice.totalCredit + cr).toFixed(2));
      curSlice.netBalance = Number((curSlice.totalDebit - curSlice.totalCredit).toFixed(2));
      gstinMap.set(gKey, curSlice);

      return {
        voucherId: String(r.voucher_id || ""),
        entityId: String(r.entity_id || ""),
        entityName: ent?.entityName || "Subsidiary",
        companyCode: ent?.companyCode || "",
        voucherNumber: String(r.voucher_number || ""),
        voucherType: String(r.voucher_type || ""),
        postingDate: String(r.posting_date || ""),
        supplierInvoiceNo: String(r.supplier_invoice_no || ""),
        supplierInvoiceDate: String(r.supplier_invoice_date || ""),
        partyNameInSub: String(r.party_name || ""),
        partyGstin: cleanGstin,
        debit: dr,
        credit: cr,
        gstAmount: Number(r.gst_amount || 0),
        cgstAmount: Number(r.cgst_amount || 0),
        sgstAmount: Number(r.sgst_amount || 0),
        igstAmount: Number(r.igst_amount || 0),
        isImport: Boolean(r.is_import),
        isRcm: Boolean(r.is_rcm),
        isEligibleForItc: r.is_eligible_for_itc !== false,
        isItcReversed: Boolean(r.is_itc_reversed),
        runningBalance: running,
        narration: String(r.narration || ""),
      };
    }
  );

  // Compute true PAN-wide FIFO discharge across ALL GSTINs before applying any view filter
  const fifoDischarge = computeFifoPurchaseDischarge(
    allEntries.map((e) => ({
      voucherId: e.voucherId,
      entityId: e.entityId,
      entityName: e.entityName,
      companyCode: e.companyCode,
      voucherNumber: e.voucherNumber,
      voucherType: e.voucherType,
      postingDate: e.postingDate,
      supplierInvoiceNo: e.supplierInvoiceNo,
      supplierInvoiceDate: e.supplierInvoiceDate,
      partyName: e.partyNameInSub || matched.canonicalName,
      partyGstin: e.partyGstin,
      debit: e.debit,
      credit: e.credit,
      gstAmount: e.gstAmount,
      cgstAmount: e.cgstAmount,
      sgstAmount: e.sgstAmount,
      igstAmount: e.igstAmount,
      isImport: e.isImport,
      isRcm: e.isRcm,
      isEligibleForItc: e.isEligibleForItc,
      isItcReversed: e.isItcReversed,
    })),
    {
      openingDebitAdvance: matched.totalOpeningBalance > 0 ? matched.totalOpeningBalance : 0,
    }
  );

  const gstinFilter = (opts.gstin || "ALL").trim().toUpperCase() || "ALL";
  const entries =
    gstinFilter === "ALL"
      ? allEntries
      : allEntries.filter((e) => (e.partyGstin || "UNREGISTERED") === gstinFilter);

  const gstinBreakdown = Array.from(gstinMap.values()).sort(
    (a, b) => b.voucherCount - a.voucherCount || a.gstin.localeCompare(b.gstin)
  );

  return {
    groupKey: matched.groupKey,
    pan: matched.pan,
    canonicalName: matched.canonicalName,
    gstins: matched.gstins,
    gstinFilter,
    gstinBreakdown,
    subsidiaries: matched.subsidiaries,
    openingBalance: matched.totalOpeningBalance,
    closingBalance: running,
    fifoDischarge,
    entries,
  };
}

/**
 * Atomically standardizes all spelling variants (e.g., "Ram" vs "Rama") belonging to the same
 * 10-character PAN across ALL (or selected) subsidiaries' party_profiles, vouchers,
 * chart_of_accounts (Sundry Debtors / Creditors / party groups), and bill_allocations.
 */
export async function standardizePanPartyName(
  tenantId: string,
  input: {
    pan?: string;
    groupKey?: string;
    canonicalName: string;
    aliasNames?: string[];
    entityIds?: string[];
  }
): Promise<{
  ok: boolean;
  canonicalName: string;
  pan: string;
  previousAliases: string[];
  updatedPartyProfiles: number;
  updatedVouchers: number;
  updatedChartOfAccounts: number;
  updatedBillAllocations: number;
}> {
  await ensureErpSchemaReady();
  const cleanCanonical = input.canonicalName.trim();
  if (!cleanCanonical || cleanCanonical.length < 2) {
    throw new Error("Canonical party name must be at least 2 characters.");
  }
  const cleanPan = (input.pan || "").trim().toUpperCase();
  const hasValidPan = /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cleanPan);
  const scopeEntitySet =
    Array.isArray(input.entityIds) && input.entityIds.length > 0
      ? new Set(input.entityIds)
      : null;

  return await db.transaction(async (tx) => {
    const allProfiles = await tx
      .select({
        id: partyProfiles.id,
        entity_id: partyProfiles.entity_id,
        name: partyProfiles.name,
        pan: partyProfiles.pan,
        gstin: partyProfiles.gstin,
      })
      .from(partyProfiles)
      .where(eq(partyProfiles.tenant_id, tenantId));

    const aliasLowerSet = new Set<string>(
      (input.aliasNames ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean)
    );
    const previousAliasesSet = new Set<string>(
      (input.aliasNames ?? []).map((a) => a.trim()).filter(Boolean)
    );

    const matchedProfileIds: string[] = [];
    for (const p of allProfiles) {
      if (scopeEntitySet && p.entity_id && !scopeEntitySet.has(p.entity_id)) continue;
      const resolved = resolvePanFromInputs(p.pan, p.gstin);
      const nameLower = p.name.trim().toLowerCase();
      const matchesPan = hasValidPan && resolved === cleanPan;
      const matchesAlias = !hasValidPan && aliasLowerSet.has(nameLower);
      if (matchesPan || matchesAlias) {
        matchedProfileIds.push(p.id);
        aliasLowerSet.add(nameLower);
        previousAliasesSet.add(p.name.trim());
      }
    }

    // Also include vouchers sharing the exact 10-char PAN inside party_gstin
    const voucherCandidates = await tx
      .select({
        id: vouchers.id,
        entity_id: vouchers.entity_id,
        party_name: vouchers.party_name,
        party_gstin: vouchers.party_gstin,
      })
      .from(vouchers)
      .where(eq(vouchers.tenant_id, tenantId));

    const matchedVoucherIds: string[] = [];
    for (const v of voucherCandidates) {
      if (scopeEntitySet && !scopeEntitySet.has(v.entity_id)) continue;
      const vPan = extractPanFromGstin(v.party_gstin || "");
      const vName = (v.party_name || "").trim();
      const vNameLower = vName.toLowerCase();
      if (
        (hasValidPan && vPan === cleanPan) ||
        (vNameLower && aliasLowerSet.has(vNameLower))
      ) {
        matchedVoucherIds.push(v.id);
        if (vName) {
          aliasLowerSet.add(vNameLower);
          previousAliasesSet.add(vName);
        }
      }
    }

    let updatedPartyProfiles = 0;
    if (matchedProfileIds.length > 0) {
      const updP = await tx
        .update(partyProfiles)
        .set(
          hasValidPan
            ? { name: cleanCanonical, pan: cleanPan }
            : { name: cleanCanonical }
        )
        .where(
          and(
            eq(partyProfiles.tenant_id, tenantId),
            inArray(partyProfiles.id, matchedProfileIds)
          )
        )
        .returning({ id: partyProfiles.id });
      updatedPartyProfiles = updP.length;
    }

    let updatedVouchers = 0;
    if (matchedVoucherIds.length > 0) {
      const updV = await tx
        .update(vouchers)
        .set({ party_name: cleanCanonical })
        .where(
          and(
            eq(vouchers.tenant_id, tenantId),
            inArray(vouchers.id, matchedVoucherIds)
          )
        )
        .returning({ id: vouchers.id });
      updatedVouchers = updV.length;
    }

    // Rename matching party ledgers inside chart_of_accounts (never touch tax/bank/cash/sales/purchase heads)
    let updatedChartOfAccounts = 0;
    let updatedBillAllocations = 0;
    const aliasArr = Array.from(aliasLowerSet);
    if (aliasArr.length > 0) {
      const coaCandidates = await tx
        .select({
          id: chartOfAccounts.id,
          entity_id: chartOfAccounts.entity_id,
          name: chartOfAccounts.name,
          sub_group: chartOfAccounts.sub_group,
          parent_group_name: chartOfAccounts.parent_group_name,
          is_bank_account: chartOfAccounts.is_bank_account,
        })
        .from(chartOfAccounts)
        .where(eq(chartOfAccounts.tenant_id, tenantId));

      const matchedCoaIds = coaCandidates
        .filter((c) => {
          if (c.is_bank_account) return false;
          if (scopeEntitySet && c.entity_id && !scopeEntitySet.has(c.entity_id)) return false;
          const grp = `${c.sub_group || ""} ${c.parent_group_name || ""}`.toLowerCase();
          const isPartyGroup =
            /debtor|creditor|party|supplier|customer|vendor|receivable|payable|loan|branch|division/i.test(grp) &&
            !/gst|cgst|sgst|igst|utgst|cess|tds|tcs|tax|duty|sales|purchase|bank|cash|capital|round|expense|income/i.test(
              grp
            );
          return isPartyGroup && aliasLowerSet.has(c.name.trim().toLowerCase());
        })
        .map((c) => c.id);

      if (matchedCoaIds.length > 0) {
        const updC = await tx
          .update(chartOfAccounts)
          .set({ name: cleanCanonical })
          .where(
            and(
              eq(chartOfAccounts.tenant_id, tenantId),
              inArray(chartOfAccounts.id, matchedCoaIds)
            )
          )
          .returning({ id: chartOfAccounts.id });
        updatedChartOfAccounts = updC.length;
      }

      const billCandidates = await tx
        .select({
          id: billAllocations.id,
          entity_id: billAllocations.entity_id,
          party_name: billAllocations.party_name,
        })
        .from(billAllocations)
        .where(eq(billAllocations.tenant_id, tenantId));

      const matchedBillIds = billCandidates
        .filter(
          (b) =>
            (!scopeEntitySet || scopeEntitySet.has(b.entity_id)) &&
            aliasLowerSet.has((b.party_name || "").trim().toLowerCase())
        )
        .map((b) => b.id);

      if (matchedBillIds.length > 0) {
        const updB = await tx
          .update(billAllocations)
          .set({ party_name: cleanCanonical })
          .where(
            and(
              eq(billAllocations.tenant_id, tenantId),
              inArray(billAllocations.id, matchedBillIds)
            )
          )
          .returning({ id: billAllocations.id });
        updatedBillAllocations = updB.length;
      }
    }

    return {
      ok: true,
      canonicalName: cleanCanonical,
      pan: hasValidPan ? cleanPan : "",
      previousAliases: Array.from(previousAliasesSet),
      updatedPartyProfiles,
      updatedVouchers,
      updatedChartOfAccounts,
      updatedBillAllocations,
    };
  });
}

export interface SameGstinMatchPreview {
  totalGstinsScanned: number;
  safeClusters: GstinMatchCluster[];
  collisionClusters: GstinMatchCluster[];
  alreadyUniformCount: number;
}

/**
 * Scans all entities/subsidiaries in a tenant by exact 15-char GSTIN and splits
 * multi-spelling groups into SAFE clusters (auto-matchable) vs PROTECTED COLLISIONS
 * (bank GSTINs, own-company GSTINs, generic ledgers, or unrelated vendors).
 */
export async function previewSameGstinNameMatches(
  tenantId: string,
  opts?: { entityIds?: string[] }
): Promise<SameGstinMatchPreview> {
  await ensureErpSchemaReady();
  const scopeIds = Array.isArray(opts?.entityIds) && opts.entityIds.length > 0 ? opts.entityIds : null;

  const [entityList, profileAggRes, vchAggRes] = await Promise.all([
    db
      .select({ id: entities.id, company_code: entities.company_code, gstin: entities.gstin })
      .from(entities)
      .where(eq(entities.tenant_id, tenantId)),
    db.execute(sql`
      SELECT
        upper(trim(coalesce(p.gstin, ''))) AS gstin,
        p.entity_id,
        trim(p.name) AS party_name,
        COUNT(*)::int AS profile_count
      FROM party_profiles p
      WHERE p.tenant_id = ${tenantId}::uuid
        AND length(trim(coalesce(p.gstin, ''))) = 15
        AND trim(coalesce(p.name, '')) <> ''
        ${scopeIds ? sql`AND p.entity_id IN (${sql.join(scopeIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``}
      GROUP BY upper(trim(coalesce(p.gstin, ''))), p.entity_id, trim(p.name)
    `),
    db.execute(sql`
      SELECT
        upper(trim(coalesce(v.party_gstin, ''))) AS gstin,
        v.entity_id,
        trim(v.party_name) AS party_name,
        COUNT(*)::int AS voucher_count
      FROM vouchers v
      WHERE v.tenant_id = ${tenantId}::uuid
        AND v.status = 'POSTED'
        AND length(trim(coalesce(v.party_gstin, ''))) = 15
        AND trim(coalesce(v.party_name, '')) <> ''
        ${scopeIds ? sql`AND v.entity_id IN (${sql.join(scopeIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``}
      GROUP BY upper(trim(coalesce(v.party_gstin, ''))), v.entity_id, trim(v.party_name)
    `),
  ]);

  const ownEntityGstins = new Set<string>();
  const entityCodeMap = new Map<string, string>();
  for (const e of entityList) {
    entityCodeMap.set(e.id, e.company_code || e.id.slice(0, 6));
    const g = (e.gstin || "").trim().toUpperCase();
    if (FULL_GSTIN_REGEX.test(g)) ownEntityGstins.add(g);
  }

  type VariantAcc = {
    name: string;
    voucherCount: number;
    profileCount: number;
    entityIds: Set<string>;
    entityCodes: Set<string>;
  };
  const byGstin = new Map<string, Map<string, VariantAcc>>();

  const addEntry = (gstin: string, entityId: string, name: string, vCount: number, pCount: number) => {
    if (!gstin || !name) return;
    let map = byGstin.get(gstin);
    if (!map) {
      map = new Map<string, VariantAcc>();
      byGstin.set(gstin, map);
    }
    let acc = map.get(name);
    if (!acc) {
      acc = { name, voucherCount: 0, profileCount: 0, entityIds: new Set(), entityCodes: new Set() };
      map.set(name, acc);
    }
    acc.voucherCount += vCount;
    acc.profileCount += pCount;
    if (entityId) {
      acc.entityIds.add(entityId);
      const ec = entityCodeMap.get(entityId);
      if (ec) acc.entityCodes.add(ec);
    }
  };

  for (const r of (profileAggRes.rows ?? []) as Array<Record<string, unknown>>) {
    addEntry(
      String(r.gstin || "").trim().toUpperCase(),
      String(r.entity_id || ""),
      String(r.party_name || "").trim(),
      0,
      Number(r.profile_count || 0)
    );
  }
  for (const r of (vchAggRes.rows ?? []) as Array<Record<string, unknown>>) {
    addEntry(
      String(r.gstin || "").trim().toUpperCase(),
      String(r.entity_id || ""),
      String(r.party_name || "").trim(),
      Number(r.voucher_count || 0),
      0
    );
  }

  const gstinKeys = Array.from(byGstin.keys());
  const cacheMap = new Map<string, string>();
  if (gstinKeys.length > 0) {
    const validLookup = gstinKeys.filter((g) => FULL_GSTIN_REGEX.test(g));
    for (let i = 0; i < validLookup.length; i += 500) {
      const chunk = validLookup.slice(i, i + 500);
      const rows = await db
        .select({
          gstin: gstinDirectoryCache.gstin,
          trade_name: gstinDirectoryCache.trade_name,
          legal_name: gstinDirectoryCache.legal_name,
        })
        .from(gstinDirectoryCache)
        .where(inArray(gstinDirectoryCache.gstin, chunk));
      for (const row of rows) {
        const best = (row.trade_name || row.legal_name || "").trim();
        if (best) cacheMap.set(row.gstin.trim().toUpperCase(), best);
      }
    }
  }

  const safeClusters: GstinMatchCluster[] = [];
  const collisionClusters: GstinMatchCluster[] = [];
  let alreadyUniformCount = 0;

  for (const [gstin, variantMap] of byGstin.entries()) {
    const variants: GstinNameVariantInput[] = Array.from(variantMap.values()).map((v) => ({
      name: v.name,
      voucherCount: v.voucherCount,
      profileCount: v.profileCount,
      entityIds: Array.from(v.entityIds),
      entityCodes: Array.from(v.entityCodes).sort(),
    }));
    const cluster = classifySameGstinCluster({
      gstin,
      variants,
      cacheName: cacheMap.get(gstin) ?? null,
      ownEntityGstins,
    });
    if (cluster.status === "SAFE") safeClusters.push(cluster);
    else if (cluster.status === "COLLISION") collisionClusters.push(cluster);
    else alreadyUniformCount++;
  }

  safeClusters.sort((a, b) => b.entityCount - a.entityCount || b.totalVouchers - a.totalVouchers);
  collisionClusters.sort(
    (a, b) => b.totalVouchers - a.totalVouchers || b.distinctVariantCount - a.distinctVariantCount
  );

  return {
    totalGstinsScanned: byGstin.size,
    safeClusters,
    collisionClusters,
    alreadyUniformCount,
  };
}

/**
 * Safely applies standardized party names strictly by exact 15-char GSTIN across subsidiaries.
 * Strictly SKIPS any GSTIN classified as a collision (Bank GSTIN, own-company GSTIN,
 * generic ledger, or unrelated multi-party reuse) and protects shared COA/bill names.
 */
export async function applySameGstinNameMatches(
  tenantId: string,
  input: {
    gstins: string[];
    overrides?: Record<string, string>;
    entityIds?: string[];
  }
): Promise<{
  ok: boolean;
  appliedGstins: Array<{
    gstin: string;
    canonicalName: string;
    updatedPartyProfiles: number;
    updatedVouchers: number;
    updatedChartOfAccounts: number;
    updatedBillAllocations: number;
  }>;
  skippedCollisions: Array<{
    gstin: string;
    reason: string;
    label: string;
  }>;
  totals: {
    gstinsApplied: number;
    updatedPartyProfiles: number;
    updatedVouchers: number;
    updatedChartOfAccounts: number;
    updatedBillAllocations: number;
  };
}> {
  const preview = await previewSameGstinNameMatches(tenantId, { entityIds: input.entityIds });
  const safeMap = new Map(preview.safeClusters.map((c) => [c.gstin, c]));
  const collisionMap = new Map(preview.collisionClusters.map((c) => [c.gstin, c]));

  const requestedGstins = Array.from(
    new Set(input.gstins.map((g) => String(g || "").trim().toUpperCase()).filter(Boolean))
  );

  const skippedCollisions: Array<{ gstin: string; reason: string; label: string }> = [];
  const toApply: Array<{ gstin: string; canonicalName: string; oldNamesLower: Set<string>; targetEntityIds: Set<string> }> = [];

  for (const g of requestedGstins) {
    const col = collisionMap.get(g);
    if (col) {
      skippedCollisions.push({
        gstin: g,
        reason: col.collisionReason,
        label: col.collisionLabel,
      });
      continue;
    }
    const safe = safeMap.get(g);
    if (!safe) continue;
    const override = (input.overrides?.[g] || "").replace(/[\x00-\x1F\x7F]+/g, " ").trim();
    const canonicalName = override.length >= 2 ? override : safe.suggestedCanonicalName;
    if (!canonicalName || canonicalName.length < 2) continue;
    toApply.push({
      gstin: g,
      canonicalName,
      oldNamesLower: new Set(safe.variants.map((v) => v.name.trim().toLowerCase()).filter(Boolean)),
      targetEntityIds: new Set(safe.variants.flatMap((v) => v.entityIds).filter(Boolean)),
    });
  }

  if (toApply.length === 0) {
    return {
      ok: true,
      appliedGstins: [],
      skippedCollisions,
      totals: {
        gstinsApplied: 0,
        updatedPartyProfiles: 0,
        updatedVouchers: 0,
        updatedChartOfAccounts: 0,
        updatedBillAllocations: 0,
      },
    };
  }

  const scopeEntityIds =
    Array.isArray(input.entityIds) && input.entityIds.length > 0 ? input.entityIds : null;

  // Build exclusive ownership index so COA / bill_allocations are NEVER renamed if another GSTIN shares the same (entity_id, name)
  const [nameOwnersP, nameOwnersV] = await Promise.all([
    db.execute(sql`
      SELECT entity_id, lower(trim(name)) AS nkey,
        ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(upper(trim(coalesce(gstin, ''))), '')), NULL) AS gstins
      FROM party_profiles
      WHERE tenant_id = ${tenantId}::uuid
        AND trim(coalesce(name, '')) <> ''
      GROUP BY entity_id, lower(trim(name))
    `),
    db.execute(sql`
      SELECT entity_id, lower(trim(party_name)) AS nkey,
        ARRAY_REMOVE(ARRAY_AGG(DISTINCT NULLIF(upper(trim(coalesce(party_gstin, ''))), '')), NULL) AS gstins
      FROM vouchers
      WHERE tenant_id = ${tenantId}::uuid
        AND status = 'POSTED'
        AND trim(coalesce(party_name, '')) <> ''
      GROUP BY entity_id, lower(trim(party_name))
    `),
  ]);

  const ownerGstins = new Map<string, Set<string>>();
  for (const r of [
    ...((nameOwnersP.rows ?? []) as Array<Record<string, unknown>>),
    ...((nameOwnersV.rows ?? []) as Array<Record<string, unknown>>),
  ]) {
    const eid = String(r.entity_id || "");
    const nk = String(r.nkey || "");
    if (!nk) continue;
    const key = `${eid}::${nk}`;
    let set = ownerGstins.get(key);
    if (!set) {
      set = new Set<string>();
      ownerGstins.set(key, set);
    }
    const arr = Array.isArray(r.gstins) ? (r.gstins as unknown[]) : [];
    for (const item of arr) {
      const gg = String(item || "").trim().toUpperCase();
      if (gg) set.add(gg);
    }
  }

  const isExclusiveToGstin = (entityId: string | null, nameLower: string, gstin: string): boolean => {
    const set = ownerGstins.get(`${entityId || ""}::${nameLower}`);
    if (!set || set.size === 0) return false;
    return set.size === 1 && set.has(gstin);
  };

  return await db.transaction(async (tx) => {
    const appliedGstins: Array<{
      gstin: string;
      canonicalName: string;
      updatedPartyProfiles: number;
      updatedVouchers: number;
      updatedChartOfAccounts: number;
      updatedBillAllocations: number;
    }> = [];

    const scopeSqlP = scopeEntityIds
      ? sql`AND entity_id IN (${sql.join(scopeEntityIds.map((id) => sql`${id}::uuid`), sql`, `)})`
      : sql``;

    const allCoa = await tx
      .select({
        id: chartOfAccounts.id,
        entity_id: chartOfAccounts.entity_id,
        name: chartOfAccounts.name,
        sub_group: chartOfAccounts.sub_group,
        parent_group_name: chartOfAccounts.parent_group_name,
        is_bank_account: chartOfAccounts.is_bank_account,
      })
      .from(chartOfAccounts)
      .where(eq(chartOfAccounts.tenant_id, tenantId));

    let totalProfiles = 0;
    let totalVouchers = 0;
    let totalCoa = 0;
    let totalBills = 0;

    for (const item of toApply) {
      const updPRes = await tx.execute(sql`
        UPDATE party_profiles
        SET name = ${item.canonicalName}
        WHERE tenant_id = ${tenantId}::uuid
          AND upper(trim(coalesce(gstin, ''))) = ${item.gstin}
          AND trim(name) <> ${item.canonicalName}
          ${scopeSqlP}
        RETURNING id
      `);
      const updatedPartyProfiles = (updPRes.rows ?? []).length;

      const updVRes = await tx.execute(sql`
        UPDATE vouchers
        SET party_name = ${item.canonicalName}
        WHERE tenant_id = ${tenantId}::uuid
          AND upper(trim(coalesce(party_gstin, ''))) = ${item.gstin}
          AND status <> 'CANCELLED'
          AND trim(coalesce(party_name, '')) <> ${item.canonicalName}
          ${scopeSqlP}
        RETURNING id
      `);
      const updatedVoucherIds = ((updVRes.rows ?? []) as Array<Record<string, unknown>>).map((r) =>
        String(r.id)
      );
      const updatedVouchers = updatedVoucherIds.length;

      const matchedCoaIds = allCoa
        .filter((c) => {
          if (c.is_bank_account) return false;
          if (scopeEntityIds && c.entity_id && !scopeEntityIds.includes(c.entity_id)) return false;
          if (!item.targetEntityIds.has(c.entity_id || "")) return false;
          const nmLower = c.name.trim().toLowerCase();
          if (!item.oldNamesLower.has(nmLower)) return false;
          if (c.name.trim() === item.canonicalName) return false;
          if (!isExclusiveToGstin(c.entity_id, nmLower, item.gstin)) return false;
          const grp = `${c.sub_group || ""} ${c.parent_group_name || ""}`.toLowerCase();
          return (
            /debtor|creditor|party|supplier|customer|vendor|receivable|payable|loan|branch|division/i.test(grp) &&
            !/gst|cgst|sgst|igst|utgst|cess|tds|tcs|tax|duty|sales|purchase|bank|cash|capital|round|expense|income/i.test(
              grp
            )
          );
        })
        .map((c) => c.id);

      let updatedChartOfAccounts = 0;
      if (matchedCoaIds.length > 0) {
        const updC = await tx
          .update(chartOfAccounts)
          .set({ name: item.canonicalName })
          .where(and(eq(chartOfAccounts.tenant_id, tenantId), inArray(chartOfAccounts.id, matchedCoaIds)))
          .returning({ id: chartOfAccounts.id });
        updatedChartOfAccounts = updC.length;
      }

      // Update bill_allocations strictly linked to vouchers of THIS exact GSTIN
      const updBRes = await tx.execute(sql`
        UPDATE bill_allocations b
        SET party_name = ${item.canonicalName}
        FROM vouchers v
        WHERE b.voucher_id = v.id
          AND b.tenant_id = ${tenantId}::uuid
          AND v.tenant_id = ${tenantId}::uuid
          AND upper(trim(coalesce(v.party_gstin, ''))) = ${item.gstin}
          AND v.status <> 'CANCELLED'
          AND trim(coalesce(b.party_name, '')) <> ${item.canonicalName}
          ${scopeEntityIds ? sql`AND b.entity_id IN (${sql.join(scopeEntityIds.map((id) => sql`${id}::uuid`), sql`, `)})` : sql``}
        RETURNING b.id
      `);
      const updatedBillAllocations = (updBRes.rows ?? []).length;

      appliedGstins.push({
        gstin: item.gstin,
        canonicalName: item.canonicalName,
        updatedPartyProfiles,
        updatedVouchers,
        updatedChartOfAccounts,
        updatedBillAllocations,
      });

      totalProfiles += updatedPartyProfiles;
      totalVouchers += updatedVouchers;
      totalCoa += updatedChartOfAccounts;
      totalBills += updatedBillAllocations;
    }

    return {
      ok: true,
      appliedGstins,
      skippedCollisions,
      totals: {
        gstinsApplied: appliedGstins.length,
        updatedPartyProfiles: totalProfiles,
        updatedVouchers: totalVouchers,
        updatedChartOfAccounts: totalCoa,
        updatedBillAllocations: totalBills,
      },
    };
  });
}
