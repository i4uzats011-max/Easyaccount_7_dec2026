import "server-only";
import { and, asc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { fuzzyScoreText } from "./fuzzy-ledger-search";
import {
  accountGroups,
  bankAllocations,
  billAllocations,
  chartOfAccounts,
  db,
  entities,
  godowns,
  gstPortalRecords,
  inventoryItems,
  inventoryMovements,
  journalLines,
  partyProfiles,
  stockCategories,
  stockGroups,
  unitMasters,
  voucherInventoryLines,
  vouchers,
  voucherTypes,
  type AccountGroup,
  type BankAllocation,
  type BillAllocation,
  type Entity,
  type GlAccount,
  type InventoryItem,
  type JournalLine,
  type PartyProfile,
  type Voucher,
  type VoucherInventoryLine,
} from "@/db";
import { ensureErpSchemaReady } from "@/lib/accounting";
import { resolvePanFromInputs, verifyGstinChecksum } from "@/lib/gstin-utils";
import { getStandardUnitConversionFactor } from "@/lib/unit-conversion";

function round4(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(4));
}

function toBaseQtyForItem(qty: number, unitCode: string | null | undefined, baseUnit: string | null | undefined): number {
  const q = Number.isFinite(qty) ? qty : 0;
  if (!unitCode || !baseUnit) return q;
  const f = getStandardUnitConversionFactor(unitCode, baseUnit);
  return f !== null && f > 0 ? q * f : q;
}

export const INDIAN_FY_MONTHS = [
  { idx: 4, label: "April", short: "Apr" },
  { idx: 5, label: "May", short: "May" },
  { idx: 6, label: "June", short: "Jun" },
  { idx: 7, label: "July", short: "Jul" },
  { idx: 8, label: "August", short: "Aug" },
  { idx: 9, label: "September", short: "Sep" },
  { idx: 10, label: "October", short: "Oct" },
  { idx: 11, label: "November", short: "Nov" },
  { idx: 12, label: "December", short: "Dec" },
  { idx: 1, label: "January", short: "Jan" },
  { idx: 2, label: "February", short: "Feb" },
  { idx: 3, label: "March", short: "Mar" },
] as const;

const NATIONAL_HOLIDAY_MMDD = new Set(["01-26", "08-15", "10-02", "12-25"]);

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

function monthNumFromIso(iso: string): number {
  const m = Number((iso || "").slice(5, 7));
  return m >= 1 && m <= 12 ? m : 0;
}

function monthKeyFromIso(iso: string): string {
  return (iso || "").slice(0, 7);
}

function fyRangeForDate(from?: string | null, to?: string | null): { from: string; to: string } {
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from) && to && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
    return { from, to };
  }
  return { from: "2020-04-01", to: "2030-03-31" };
}

function daysBetween(olderIso: string, refIso: string): number {
  const a = Date.parse(olderIso);
  const b = Date.parse(refIso);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.floor((b - a) / 86_400_000));
}

function isSundayOrHoliday(iso: string): { hit: boolean; reason: string } {
  if (!iso || iso.length < 10) return { hit: false, reason: "" };
  const mmdd = iso.slice(5, 10);
  if (NATIONAL_HOLIDAY_MMDD.has(mmdd)) return { hit: true, reason: `National Holiday (${mmdd})` };
  const d = new Date(`${iso}T00:00:00Z`);
  if (!Number.isNaN(d.getTime()) && d.getUTCDay() === 0) return { hit: true, reason: "Sunday" };
  return { hit: false, reason: "" };
}

function uqcForUnit(unit: string, map: Map<string, string>): string {
  const u = (unit || "PCS").trim().toUpperCase();
  return map.get(u) || `${u}-${u}`;
}

export interface ReportFilterOptions {
  tenantId: string;
  entityIds?: string[] | null;
  mode?: string;
  from?: string | null;
  to?: string | null;
  search?: string | null;
  voucherType?: string | null;
  groupName?: string | null;
  ledgerId?: string | null;
  ledgerName?: string | null;
  stockItemId?: string | null;
  stockItemName?: string | null;
  godownName?: string | null;
  stockGroupName?: string | null;
  stockCategoryName?: string | null;
  valuationMethod?: string | null;
  ageingBuckets?: number[] | null;
  hideCancelled?: boolean;
  includeOptional?: boolean;
  retPeriod?: string | null;
  gstReturnType?: string | null;
  limit?: number;
}

interface LoadedDataset {
  entities: Entity[];
  entityById: Map<string, Entity>;
  groups: AccountGroup[];
  accounts: GlAccount[];
  accountById: Map<string, GlAccount>;
  vouchers: Voucher[];
  allVouchers: Voucher[];
  journalLines: JournalLine[];
  journalLinesByVoucher: Map<string, JournalLine[]>;
  invLines: VoucherInventoryLine[];
  invLinesByVoucher: Map<string, VoucherInventoryLine[]>;
  bills: BillAllocation[];
  banks: BankAllocation[];
  items: InventoryItem[];
  itemById: Map<string, InventoryItem>;
  parties: PartyProfile[];
  partyByKey: Map<string, PartyProfile>;
  godownRows: Array<typeof godowns.$inferSelect>;
  stockGroupRows: Array<typeof stockGroups.$inferSelect>;
  stockCategoryRows: Array<typeof stockCategories.$inferSelect>;
  unitRows: Array<typeof unitMasters.$inferSelect>;
  uqcBySymbol: Map<string, string>;
  voucherTypeRows: Array<typeof voucherTypes.$inferSelect>;
  portalRows: Array<typeof gstPortalRecords.$inferSelect>;
  from: string;
  to: string;
  asOfDate: string;
}

async function loadTenantDataset(opts: ReportFilterOptions): Promise<LoadedDataset> {
  await ensureErpSchemaReady();
  const { from, to } = fyRangeForDate(opts.from, opts.to);
  const scopeIds = opts.entityIds?.filter(Boolean) ?? null;
  const hasEntityScope = Boolean(scopeIds && scopeIds.length > 0);
  const mode = opts.mode || "trial_balance";
  const isRegisterColumnar = mode === "register_columnar";
  const needBankRows =
    mode === "cash_flow" ||
    mode === "funds_flow" ||
    mode === "gst_challan_recon" ||
    mode === "gst_suite" ||
    mode === "exceptions" ||
    mode === "data_analysis" ||
    mode === "voucher_verification" ||
    mode === "account_books";
  const needJlRows = mode !== "register_monthly";
  const needViRows =
    mode === "inventory_books" ||
    mode === "inventory_statements" ||
    mode === "gst_suite" ||
    mode === "register_columnar" ||
    mode === "data_analysis" ||
    mode === "exceptions" ||
    mode === "voucher_verification";
  const needItemRows =
    mode === "inventory_books" ||
    mode === "inventory_statements" ||
    mode === "statistics" ||
    mode === "gst_suite" ||
    mode === "exceptions" ||
    mode === "data_analysis";
  const needBillRows =
    mode === "outstandings" ||
    mode === "msme_annexure" ||
    mode === "msme_update" ||
    mode === "msme_suite" ||
    mode === "exceptions" ||
    mode === "voucher_verification" ||
    mode === "account_books";
  // Scope heavy audit/verification scans to the selected period so 57k+ voucher databases never OOM Node RAM.
  // Fast full-history exception counts are served via SQL-only /api/accounting/quick-reports.
  const needFullHistoryVouchers = mode === "outstandings";

  const vchWhereParts = [eq(vouchers.tenant_id, opts.tenantId)];
  if (hasEntityScope) vchWhereParts.push(inArray(vouchers.entity_id, scopeIds!));
  if (!needFullHistoryVouchers) {
    vchWhereParts.push(gte(vouchers.posting_date, from));
    vchWhereParts.push(lte(vouchers.posting_date, to));
  }
  const vTypeUpper = (opts.voucherType || "ALL").toUpperCase();
  const isCashBook = vTypeUpper === "CASH_BOOK" && (isRegisterColumnar || mode === "register_monthly");
  if (isCashBook) {
    const cashScopeSql = hasEntityScope
      ? sql`AND jl.entity_id IN (${sql.join(scopeIds!.map((id) => sql`${id}::uuid`), sql`, `)})`
      : sql``;
    const cashRes = await db.execute(sql`
      SELECT DISTINCT jl.voucher_id::text AS voucher_id
      FROM journal_lines jl
      INNER JOIN chart_of_accounts a ON a.id = jl.account_id
      INNER JOIN vouchers v ON v.id = jl.voucher_id
      WHERE jl.tenant_id = ${opts.tenantId}::uuid
        AND v.posting_date >= ${from}
        AND v.posting_date <= ${to}
        ${cashScopeSql}
        AND (
          (COALESCE(a.parent_group_name,'') || ' ' || COALESCE(a.sub_group,'')) ~* 'cash[\\s-]*in[\\s-]*hand'
          OR (
            COALESCE(a.is_bank_account, false) = false
            AND COALESCE(a.name,'') ~* '\\ycash\\y'
            AND (COALESCE(a.parent_group_name,'') || ' ' || COALESCE(a.sub_group,'') || ' ' || COALESCE(a.name,'')) !~* 'bank|cash\\s*credit|cc\\s*a/c|cash\\s*back|cashback|cash\\s*discount|cash\\s*sales|cash\\s*purchase'
          )
        )
      LIMIT 5000
    `);
    const cashVchIds = ((cashRes.rows ?? []) as Array<{ voucher_id: string }>).map((r) => r.voucher_id);
    vchWhereParts.push(
      inArray(vouchers.id, cashVchIds.length > 0 ? cashVchIds : ["00000000-0000-0000-0000-000000000000"])
    );
  } else if (isRegisterColumnar && vTypeUpper !== "ALL") {
    vchWhereParts.push(eq(vouchers.voucher_type, vTypeUpper as Voucher["voucher_type"]));
  }
  if (isRegisterColumnar && opts.hideCancelled) {
    vchWhereParts.push(ne(vouchers.status, "CANCELLED"));
  }
  const hasSearch = Boolean((opts.search || "").trim());
  const colLimit = opts.limit || 250;

  // Fetch metadata + scoped vouchers first so heavy child lines only load for matching vouchers
  const [
    entRows,
    grpRows,
    accRows,
    vchRowsRaw,
    ptyRows,
    gdnRows,
    sgRows,
    scRows,
    uRows,
    vtRows,
    portalRows,
  ] = await Promise.all([
    db.select().from(entities).where(eq(entities.tenant_id, opts.tenantId)),
    db.select().from(accountGroups).where(eq(accountGroups.tenant_id, opts.tenantId)),
    db
      .select()
      .from(chartOfAccounts)
      .where(
        hasEntityScope
          ? and(eq(chartOfAccounts.tenant_id, opts.tenantId), inArray(chartOfAccounts.entity_id, scopeIds!))
          : eq(chartOfAccounts.tenant_id, opts.tenantId)
      ),
    isRegisterColumnar && !hasSearch
      ? db
          .select()
          .from(vouchers)
          .where(and(...vchWhereParts))
          .orderBy(asc(vouchers.posting_date))
          .limit(colLimit)
      : db
          .select()
          .from(vouchers)
          .where(and(...vchWhereParts)),
    db
      .select()
      .from(partyProfiles)
      .where(
        hasEntityScope
          ? and(
              eq(partyProfiles.tenant_id, opts.tenantId),
              or(inArray(partyProfiles.entity_id, scopeIds!), isNull(partyProfiles.entity_id))
            )
          : eq(partyProfiles.tenant_id, opts.tenantId)
      ),
    mode === "inventory_books" || mode === "inventory_statements" || mode === "statistics"
      ? db
          .select()
          .from(godowns)
          .where(
            hasEntityScope
              ? and(eq(godowns.tenant_id, opts.tenantId), inArray(godowns.entity_id, scopeIds!))
              : eq(godowns.tenant_id, opts.tenantId)
          )
      : Promise.resolve([]),
    mode === "inventory_books" || mode === "inventory_statements"
      ? db
          .select()
          .from(stockGroups)
          .where(
            hasEntityScope
              ? and(eq(stockGroups.tenant_id, opts.tenantId), inArray(stockGroups.entity_id, scopeIds!))
              : eq(stockGroups.tenant_id, opts.tenantId)
          )
      : Promise.resolve([]),
    mode === "inventory_books" || mode === "inventory_statements"
      ? db
          .select()
          .from(stockCategories)
          .where(
            hasEntityScope
              ? and(eq(stockCategories.tenant_id, opts.tenantId), inArray(stockCategories.entity_id, scopeIds!))
              : eq(stockCategories.tenant_id, opts.tenantId)
          )
      : Promise.resolve([]),
    db
      .select()
      .from(unitMasters)
      .where(
        hasEntityScope
          ? and(eq(unitMasters.tenant_id, opts.tenantId), inArray(unitMasters.entity_id, scopeIds!))
          : eq(unitMasters.tenant_id, opts.tenantId)
      ),
    mode === "statistics"
      ? db
          .select()
          .from(voucherTypes)
          .where(
            hasEntityScope
              ? and(eq(voucherTypes.tenant_id, opts.tenantId), inArray(voucherTypes.entity_id, scopeIds!))
              : eq(voucherTypes.tenant_id, opts.tenantId)
          )
      : Promise.resolve([]),
    mode === "gst_suite"
      ? db
          .select()
          .from(gstPortalRecords)
          .where(
            hasEntityScope
              ? and(eq(gstPortalRecords.tenant_id, opts.tenantId), inArray(gstPortalRecords.entity_id, scopeIds!))
              : eq(gstPortalRecords.tenant_id, opts.tenantId)
          )
      : Promise.resolve([]),
  ]);

  let vchRows = vchRowsRaw;
  if (isRegisterColumnar && hasSearch) {
    const qLower = opts.search!.trim().toLowerCase();
    vchRows = vchRowsRaw
      .filter((v) => `${v.voucher_number} ${v.party_name} ${v.narration} ${v.supplier_invoice_no} ${v.party_gstin}`.toLowerCase().includes(qLower))
      .sort((a, b) => a.posting_date.localeCompare(b.posting_date))
      .slice(0, colLimit);
  }

  const targetVchIds = vchRows.map((v) => v.id);
  const fetchChunkedByVch = async <T,>(
    fetcher: (ids: string[]) => Promise<T[]>
  ): Promise<T[]> => {
    if (targetVchIds.length === 0) return [];
    const CHUNK = 2500;
    const parts: T[][] = [];
    for (let i = 0; i < targetVchIds.length; i += CHUNK) {
      parts.push(await fetcher(targetVchIds.slice(i, i + CHUNK)));
    }
    return parts.flat();
  };

  const canChunkByVch = isRegisterColumnar || targetVchIds.length <= 20000;
  const [jlRows, viRows, billRows, bankRows, itmRowsInitial] = await Promise.all([
    !needJlRows || (canChunkByVch && targetVchIds.length === 0)
      ? Promise.resolve([])
      : canChunkByVch
        ? fetchChunkedByVch((ids) =>
            db
              .select()
              .from(journalLines)
              .where(and(eq(journalLines.tenant_id, opts.tenantId), inArray(journalLines.voucher_id, ids)))
          )
        : db
            .select()
            .from(journalLines)
            .where(
              hasEntityScope
                ? and(eq(journalLines.tenant_id, opts.tenantId), inArray(journalLines.entity_id, scopeIds!))
                : eq(journalLines.tenant_id, opts.tenantId)
            ),
    !needViRows || (canChunkByVch && targetVchIds.length === 0)
      ? Promise.resolve([])
      : canChunkByVch
        ? fetchChunkedByVch((ids) =>
            db
              .select()
              .from(voucherInventoryLines)
              .where(and(eq(voucherInventoryLines.tenant_id, opts.tenantId), inArray(voucherInventoryLines.voucher_id, ids)))
          )
        : db
            .select()
            .from(voucherInventoryLines)
            .where(
              hasEntityScope
                ? and(eq(voucherInventoryLines.tenant_id, opts.tenantId), inArray(voucherInventoryLines.entity_id, scopeIds!))
                : eq(voucherInventoryLines.tenant_id, opts.tenantId)
            ),
    needBillRows
      ? db
          .select()
          .from(billAllocations)
          .where(
            hasEntityScope
              ? and(eq(billAllocations.tenant_id, opts.tenantId), inArray(billAllocations.entity_id, scopeIds!))
              : eq(billAllocations.tenant_id, opts.tenantId)
          )
      : Promise.resolve([]),
    needBankRows
      ? db
          .select()
          .from(bankAllocations)
          .where(
            hasEntityScope
              ? and(eq(bankAllocations.tenant_id, opts.tenantId), inArray(bankAllocations.entity_id, scopeIds!))
              : eq(bankAllocations.tenant_id, opts.tenantId)
          )
      : Promise.resolve([]),
    needItemRows
      ? db
          .select()
          .from(inventoryItems)
          .where(
            hasEntityScope
              ? and(eq(inventoryItems.tenant_id, opts.tenantId), inArray(inventoryItems.entity_id, scopeIds!))
              : eq(inventoryItems.tenant_id, opts.tenantId)
          )
      : Promise.resolve([]),
  ]);

  let itmRows = itmRowsInitial;
  if (!needItemRows && isRegisterColumnar && viRows.length > 0) {
    const usedIds = Array.from(new Set(viRows.map((vi) => vi.item_id).filter((x): x is string => Boolean(x))));
    if (usedIds.length > 0) {
      const parts: InventoryItem[][] = [];
      for (let i = 0; i < usedIds.length; i += 2500) {
        parts.push(
          await db
            .select()
            .from(inventoryItems)
            .where(and(eq(inventoryItems.tenant_id, opts.tenantId), inArray(inventoryItems.id, usedIds.slice(i, i + 2500))))
        );
      }
      itmRows = parts.flat();
    }
  }

  const inScope = (eid: string | null | undefined) => !scopeIds || scopeIds.length === 0 || (eid ? scopeIds.includes(eid) : false);

  const scopedEntities = entRows.filter((e) => inScope(e.id));
  const entityById = new Map(entRows.map((e) => [e.id, e]));
  const scopedAccounts = accRows.filter((a) => !a.entity_id || inScope(a.entity_id));
  const accountById = new Map(accRows.map((a) => [a.id, a]));
  const scopedVouchersAll = vchRows.filter((v) => inScope(v.entity_id));
  const scopedVouchers = scopedVouchersAll.filter((v) => v.posting_date >= from && v.posting_date <= to);

  const jlByVch = new Map<string, JournalLine[]>();
  for (const jl of jlRows) {
    if (!inScope(jl.entity_id)) continue;
    const list = jlByVch.get(jl.voucher_id) ?? [];
    list.push(jl);
    jlByVch.set(jl.voucher_id, list);
  }

  const viByVch = new Map<string, VoucherInventoryLine[]>();
  for (const vi of viRows) {
    if (!inScope(vi.entity_id)) continue;
    const list = viByVch.get(vi.voucher_id) ?? [];
    list.push(vi);
    viByVch.set(vi.voucher_id, list);
  }

  const partyByKey = new Map<string, PartyProfile>();
  for (const p of ptyRows) {
    if (p.entity_id && !inScope(p.entity_id)) continue;
    partyByKey.set(`${p.entity_id || "TENANT"}::${p.name.trim().toLowerCase()}`, p);
    if (!partyByKey.has(`ANY::${p.name.trim().toLowerCase()}`)) {
      partyByKey.set(`ANY::${p.name.trim().toLowerCase()}`, p);
    }
  }

  const uqcBySymbol = new Map<string, string>();
  for (const u of uRows) {
    uqcBySymbol.set(u.symbol.trim().toUpperCase(), u.uqc_code || `${u.symbol}-${u.symbol}`);
  }

  const latestPosting = scopedVouchers.reduce((mx, v) => (v.posting_date > mx ? v.posting_date : mx), "");
  const asOfDate = latestPosting || new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

  return {
    entities: scopedEntities,
    entityById,
    groups: grpRows.filter((g) => !g.entity_id || inScope(g.entity_id)),
    accounts: scopedAccounts,
    accountById,
    vouchers: scopedVouchers,
    allVouchers: scopedVouchersAll,
    journalLines: jlRows.filter((j) => inScope(j.entity_id)),
    journalLinesByVoucher: jlByVch,
    invLines: viRows.filter((i) => inScope(i.entity_id)),
    invLinesByVoucher: viByVch,
    bills: billRows.filter((b) => inScope(b.entity_id)),
    banks: bankRows.filter((b) => inScope(b.entity_id)),
    items: itmRows.filter((i) => inScope(i.entity_id)),
    itemById: new Map(itmRows.map((i) => [i.id, i])),
    parties: ptyRows.filter((p) => !p.entity_id || inScope(p.entity_id)),
    partyByKey,
    godownRows: gdnRows.filter((g) => inScope(g.entity_id)),
    stockGroupRows: sgRows.filter((g) => inScope(g.entity_id)),
    stockCategoryRows: scRows.filter((c) => inScope(c.entity_id)),
    unitRows: uRows.filter((u) => !u.entity_id || inScope(u.entity_id)),
    uqcBySymbol,
    voucherTypeRows: vtRows.filter((vt) => inScope(vt.entity_id)),
    portalRows: portalRows.filter((pr) => inScope(pr.entity_id)),
    from,
    to,
    asOfDate,
  };
}

function getEffectiveOpening(acc: GlAccount): number {
  const amt = Number(acc.opening_balance || 0);
  return String(acc.opening_balance_type || "DR").toUpperCase() === "CR" ? -Math.abs(amt) : Math.abs(amt);
}

function getSignedBalance(acc: GlAccount, jlPeriodDr: number, jlPeriodCr: number): number {
  return round2(getEffectiveOpening(acc) + jlPeriodDr - jlPeriodCr);
}

function groupLabelOfAccount(acc: GlAccount): string {
  const sub = (acc.sub_group || acc.parent_group_name || "").trim();
  if (sub) return sub;
  switch (acc.account_group) {
    case "ASSET": return "Current Assets";
    case "LIABILITY": return "Current Liabilities";
    case "EQUITY": return "Capital Account";
    case "REVENUE": return "Sales Accounts";
    case "EXPENSE": return "Indirect Expenses";
    default: return "Primary";
  }
}

function isBankOrCashAccount(acc: GlAccount): boolean {
  return Boolean(acc.is_bank_account) || /bank|cash/i.test(`${acc.name} ${acc.sub_group} ${acc.parent_group_name}`);
}

function isCurrentAssetAccount(acc: GlAccount): boolean {
  if (acc.account_group !== "ASSET") return false;
  return !/fixed|plant|machinery|furniture|vehicle|building|land|computer|goodwill|investment/i.test(
    `${acc.sub_group} ${acc.parent_group_name} ${acc.name}`
  );
}

function isCurrentLiabilityAccount(acc: GlAccount): boolean {
  if (acc.account_group !== "LIABILITY") return false;
  return !/capital|reserve|secured\s*loan|unsecured\s*loan|long\s*term/i.test(
    `${acc.sub_group} ${acc.parent_group_name} ${acc.name}`
  );
}

function getItemRates(
  item: InventoryItem | undefined,
  invLinesForItem: VoucherInventoryLine[],
  vchMap: Map<string, Voucher>
): { lpc: number; avgPurchCost: number; avgSalePrice: number; lastPurchDate: string; lastPurchParty: string; lastPurchQty: number; lastSaleDate: string; lastSaleParty: string; lastSaleQty: number } {
  const purch = invLinesForItem
    .filter((l) => {
      const vt = vchMap.get(l.voucher_id)?.voucher_type || "";
      return vt === "PURCHASE" || (vt === "" && l.entry_direction === "IN");
    })
    .sort((a, b) => (vchMap.get(b.voucher_id)?.posting_date || "").localeCompare(vchMap.get(a.voucher_id)?.posting_date || ""));
  const sales = invLinesForItem
    .filter((l) => {
      const vt = vchMap.get(l.voucher_id)?.voucher_type || "";
      return vt === "SALES" || (vt === "" && l.entry_direction === "OUT");
    })
    .sort((a, b) => (vchMap.get(b.voucher_id)?.posting_date || "").localeCompare(vchMap.get(a.voucher_id)?.posting_date || ""));

  const totalPQty = purch.reduce((s, l) => s + Number(l.qty || 0), 0);
  const totalPVal = purch.reduce((s, l) => s + Math.abs(Number(l.taxable_amount || 0)), 0);
  const totalSQty = sales.reduce((s, l) => s + Number(l.qty || 0), 0);
  const totalSVal = sales.reduce((s, l) => s + Math.abs(Number(l.taxable_amount || 0)), 0);

  const lpc = purch[0] ? Number(purch[0].rate || 0) : Number(item?.avg_cost || 0);
  const avgPurchCost = totalPQty > 0 ? totalPVal / totalPQty : Number(item?.avg_cost || 0);
  const avgSalePrice = totalSQty > 0 ? totalSVal / totalSQty : 0;

  return {
    lpc: round2(lpc),
    avgPurchCost: round2(avgPurchCost),
    avgSalePrice: round2(avgSalePrice),
    lastPurchDate: purch[0] ? vchMap.get(purch[0].voucher_id)?.posting_date || "" : "",
    lastPurchParty: purch[0] ? vchMap.get(purch[0].voucher_id)?.party_name || "" : "",
    lastPurchQty: purch[0] ? Number(purch[0].qty || 0) : 0,
    lastSaleDate: sales[0] ? vchMap.get(sales[0].voucher_id)?.posting_date || "" : "",
    lastSaleParty: sales[0] ? vchMap.get(sales[0].voucher_id)?.party_name || "" : "",
    lastSaleQty: sales[0] ? Number(sales[0].qty || 0) : 0,
  };
}

function enrichVoucherRow(v: Voucher, ds: LoadedDataset) {
  const ent = ds.entityById.get(v.entity_id);
  const pty =
    ds.partyByKey.get(`${v.entity_id}::${(v.party_name || "").trim().toLowerCase()}`) ??
    ds.partyByKey.get(`ANY::${(v.party_name || "").trim().toLowerCase()}`);
  const gstin = (v.party_gstin || pty?.gstin || "").trim().toUpperCase();
  const pan = resolvePanFromInputs(pty?.pan, gstin);
  const lines = ds.journalLinesByVoucher.get(v.id) ?? [];
  const invLines = ds.invLinesByVoucher.get(v.id) ?? [];
  const totalDr = round2(lines.reduce((s, l) => s + Number(l.debit || 0), 0));
  const totalCr = round2(lines.reduce((s, l) => s + Number(l.credit || 0), 0));
  const amt = Number(v.total_amount || 0);

  let costEstimate = 0;
  const stockItems = invLines.map((il) => {
    const item = il.item_id ? ds.itemById.get(il.item_id) : undefined;
    const qty = Number(il.qty || 0);
    const baseQty = toBaseQtyForItem(qty, il.unit_code, item?.unit);
    const val = Math.abs(Number(il.taxable_amount || 0));
    const avgCostBase = Number(item?.avg_cost || 0);
    const unitCost = avgCostBase > 0 ? avgCostBase : (baseQty > 0 ? val / baseQty : 0);
    const lineCost = round2(baseQty * unitCost);
    costEstimate += lineCost;
    return {
      itemName: il.item_name,
      hsnCode: il.hsn_code || item?.hsn_code || "",
      gstRate: Number(il.gst_rate || item?.gst_rate || 0),
      qty,
      billedQty: Number(il.billed_qty || qty),
      unitCode: il.unit_code || "PCS",
      altQty: Number(il.alt_qty || 0),
      altUnitCode: il.alt_unit_code || "",
      rate: Number(il.rate || 0),
      taxableAmount: val,
      godownName: il.godown_name || "Main Location",
      batchName: il.batch_name || "Primary Batch",
      unitCost: round2(unitCost),
      lineProfit: round2(v.voucher_type === "SALES" ? val - lineCost : 0),
    };
  });

  const ledgerBreakdown: Record<string, number> = {};
  for (const jl of lines) {
    const acc = ds.accountById.get(jl.account_id);
    if (!acc) continue;
    const net = round2(Number(jl.debit || 0) - Number(jl.credit || 0));
    if (net !== 0) {
      ledgerBreakdown[acc.name] = round2((ledgerBreakdown[acc.name] || 0) + net);
    }
  }

  return {
    id: v.id,
    entityId: v.entity_id,
    entityName: ent?.name || "",
    companyCode: ent?.company_code || "",
    postingDate: v.posting_date,
    effectiveDate: v.effective_date || v.posting_date,
    voucherNumber: v.voucher_number,
    voucherType: v.voucher_type,
    voucherSubType: v.voucher_sub_type || "",
    partyName: v.status === "CANCELLED" ? "(cancelled)" : v.party_name || "",
    rawPartyName: v.party_name || "",
    partyAddress: pty?.address || "",
    consigneeAddress: v.voucher_type === "PURCHASE" ? ent?.address || pty?.address || "" : pty?.address || "",
    supplierInvoiceNo: v.supplier_invoice_no || "",
    supplierInvoiceDate: v.supplier_invoice_date || "",
    gstin,
    pan,
    salesTaxNo: "",
    serviceTaxNo: "",
    cstNo: "",
    narration: v.narration || "",
    taxableAmount: round2(Number(v.taxable_amount || 0)),
    igstAmount: round2(Number(v.igst_amount || 0)),
    cgstAmount: round2(Number(v.cgst_amount || 0)),
    sgstAmount: round2(Number(v.sgst_amount || 0)),
    cessAmount: round2(Number(v.cess_amount || 0)),
    gstAmount: round2(Number(v.gst_amount || 0)),
    totalAmount: round2(amt),
    debitAmount:
      ["PAYMENT", "PURCHASE", "DEBIT_NOTE", "EXPENSE", "JOURNAL", "STOCK_JOURNAL", "MANUFACTURING", "PAYROLL", "INTER_BRANCH", "BANK"].includes(v.voucher_type)
        ? round2(totalDr || amt)
        : 0,
    creditAmount:
      ["RECEIPT", "SALES", "CREDIT_NOTE", "CONTRA", "JOURNAL", "STOCK_JOURNAL", "MANUFACTURING", "PAYROLL", "INTER_BRANCH", "BANK"].includes(v.voucher_type)
        ? round2(totalCr || amt)
        : 0,
    grossProfit: v.voucher_type === "SALES" ? round2(Number(v.taxable_amount || 0) - costEstimate) : 0,
    grossCost: round2(costEstimate),
    status: v.status,
    auditStatus: v.audit_status || "NOT_VERIFIED",
    auditNote: v.audit_note || "",
    isManuallySampled: Boolean(v.is_manually_sampled),
    ewayBillNo: v.eway_bill_no || "",
    ewayPartBUpdated: Boolean(v.eway_part_b_updated),
    ewayValidUntil: v.eway_valid_until || "",
    transporterId: v.transporter_id || "",
    vehicleNo: v.vehicle_no || "",
    gstReconStatus: v.gst_recon_status || "PENDING",
    gstUncertainReason: v.gst_uncertain_reason || "",
    gstFilingStatus: v.gst_filing_status || "NOT_FILED",
    gstArnNo: v.gst_arn_no || "",
    isRcm: Boolean(v.is_rcm),
    isEligibleForItc: Boolean(v.is_eligible_for_itc),
    stockItems,
    ledgerBreakdown,
  };
}

export async function runDisplayReport(mode: string, opts: ReportFilterOptions) {
  const ds = await loadTenantDataset({ ...opts, mode });
  const postedVouchers = ds.vouchers.filter((v) =>
    opts.includeOptional ? v.status === "POSTED" || v.status === "OPTIONAL" : v.status === "POSTED"
  );
  const postedIds = new Set(postedVouchers.map((v) => v.id));
  const vchMap = new Map(ds.allVouchers.map((v) => [v.id, v]));
  // Classify DEBIT_NOTE direction from double-entry journal lines (zero extra DB queries):
  // REVENUE Cr => OUTWARD (sales addition); EXPENSE Cr => INWARD (purchase return reducing ITC); else voucher_sub_type fallback / OTHER.
  const classifyDebitNoteDirection = (v: Voucher): "OUTWARD" | "INWARD" | "OTHER" => {
    if (v.voucher_type !== "DEBIT_NOTE") return "OUTWARD";
    const lines = ds.journalLinesByVoucher.get(v.id) ?? [];
    let revCr = 0;
    let expCr = 0;
    for (const jl of lines) {
      const cr = Number(jl.credit || 0);
      if (cr <= 0) continue;
      const acc = jl.account_id ? ds.accountById.get(jl.account_id) : undefined;
      if (acc?.account_group === "REVENUE") revCr += cr;
      else if (acc?.account_group === "EXPENSE") expCr += cr;
    }
    if (revCr > 0) return "OUTWARD";
    if (expCr > 0) return "INWARD";
    if (/UPWARD_PRICE_REVISION_SALES/i.test(v.voucher_sub_type || "")) return "OUTWARD";
    return "OTHER";
  };

  // Aggregate per-account debit/credit across posted vouchers in range
  const drByAcc = new Map<string, number>();
  const crByAcc = new Map<string, number>();
  const txnCountByAcc = new Map<string, number>();
  const drByAccByMonth = new Map<string, Map<number, number>>();
  const crByAccByMonth = new Map<string, Map<number, number>>();

  for (const jl of ds.journalLines) {
    if (!postedIds.has(jl.voucher_id)) continue;
    const v = vchMap.get(jl.voucher_id);
    const d = Number(jl.debit || 0);
    const c = Number(jl.credit || 0);
    drByAcc.set(jl.account_id, (drByAcc.get(jl.account_id) ?? 0) + d);
    crByAcc.set(jl.account_id, (crByAcc.get(jl.account_id) ?? 0) + c);
    txnCountByAcc.set(jl.account_id, (txnCountByAcc.get(jl.account_id) ?? 0) + 1);
    const mn = monthNumFromIso(v?.posting_date || "");
    if (mn) {
      const dm = drByAccByMonth.get(jl.account_id) ?? new Map<number, number>();
      dm.set(mn, (dm.get(mn) ?? 0) + d);
      drByAccByMonth.set(jl.account_id, dm);
      const cm = crByAccByMonth.get(jl.account_id) ?? new Map<number, number>();
      cm.set(mn, (cm.get(mn) ?? 0) + c);
      crByAccByMonth.set(jl.account_id, cm);
    }
  }

  const meta = {
    mode,
    from: ds.from,
    to: ds.to,
    asOfDate: ds.asOfDate,
    companyCount: ds.entities.length,
    companies: ds.entities.map((e) => ({
      id: e.id,
      name: e.name,
      code: e.company_code,
      gstin: e.gstin || "",
      pan: e.pan_number || "",
      stateCode: e.state_code || "",
    })),
  };

  if (mode === "trial_balance") {
    // Fold posted journal movements strictly BEFORE ds.from into opening balances
    // so Opening + Period === Closing for any mid-year / quarterly / monthly date range.
    const preFromNetByAcc = new Map<string, number>();
    if (ds.from) {
      const entityScopeSql =
        ds.entities.length > 0
          ? sql`AND v.entity_id IN (${sql.join(ds.entities.map((e) => sql`${e.id}::uuid`), sql`, `)})`
          : sql``;
      const preRes = await db.execute(sql`
        SELECT
          jl.account_id::text AS account_id,
          COALESCE(SUM(jl.debit::numeric - jl.credit::numeric), 0)::float8 AS pre_net
        FROM journal_lines jl
        INNER JOIN vouchers v ON v.id = jl.voucher_id
        WHERE v.tenant_id = ${opts.tenantId}::uuid
          AND v.status = 'POSTED'
          AND v.posting_date < ${ds.from}
          ${entityScopeSql}
        GROUP BY jl.account_id
      `);
      for (const row of (preRes.rows ?? []) as Array<{ account_id: string; pre_net: number }>) {
        preFromNetByAcc.set(row.account_id, Number(row.pre_net || 0));
      }
    }
    const ledgerRows = ds.accounts.map((acc) => {
      const op = round2(getEffectiveOpening(acc) + (preFromNetByAcc.get(acc.id) ?? 0));
      const pDr = round2(drByAcc.get(acc.id) ?? 0);
      const pCr = round2(crByAcc.get(acc.id) ?? 0);
      const closing = round2(op + pDr - pCr);
      return {
        accountId: acc.id,
        entityId: acc.entity_id || "",
        entityName: acc.entity_id ? ds.entityById.get(acc.entity_id)?.name || "" : "Consolidated",
        name: acc.name,
        glCode: acc.gl_code,
        accountGroup: acc.account_group,
        groupName: groupLabelOfAccount(acc),
        openingDr: op >= 0 ? round2(op) : 0,
        openingCr: op < 0 ? round2(Math.abs(op)) : 0,
        periodDr: pDr,
        periodCr: pCr,
        closingDr: closing >= 0 ? round2(closing) : 0,
        closingCr: closing < 0 ? round2(Math.abs(closing)) : 0,
        closingSigned: closing,
        monthly: INDIAN_FY_MONTHS.map((m) => ({
          month: m.label,
          short: m.short,
          dr: round2(drByAccByMonth.get(acc.id)?.get(m.idx) ?? 0),
          cr: round2(crByAccByMonth.get(acc.id)?.get(m.idx) ?? 0),
        })),
      };
    });

    const grpMap = new Map<string, { groupName: string; accountGroup: string; openingDr: number; openingCr: number; periodDr: number; periodCr: number; closingDr: number; closingCr: number; ledgerCount: number }>();
    for (const r of ledgerRows) {
      if (r.openingDr === 0 && r.openingCr === 0 && r.periodDr === 0 && r.periodCr === 0) continue;
      const g = grpMap.get(r.groupName) ?? {
        groupName: r.groupName,
        accountGroup: r.accountGroup,
        openingDr: 0,
        openingCr: 0,
        periodDr: 0,
        periodCr: 0,
        closingDr: 0,
        closingCr: 0,
        ledgerCount: 0,
      };
      g.openingDr = round2(g.openingDr + r.openingDr);
      g.openingCr = round2(g.openingCr + r.openingCr);
      g.periodDr = round2(g.periodDr + r.periodDr);
      g.periodCr = round2(g.periodCr + r.periodCr);
      g.closingDr = round2(g.closingDr + r.closingDr);
      g.closingCr = round2(g.closingCr + r.closingCr);
      g.ledgerCount += 1;
      grpMap.set(r.groupName, g);
    }

const PRIMARY_GROUP_ORDER = [
  "Capital Account",
  "Loans (Liability)",
  "Current Liabilities",
  "Fixed Assets",
  "Investments",
  "Current Assets",
  "Branch / Divisions",
  "Suspense A/c",
  "Sales Accounts",
  "Direct Incomes",
  "Indirect Incomes",
  "Purchase Accounts",
  "Direct Expenses",
  "Indirect Expenses",
] as const;

const PRIMARY_SET = new Set<string>(PRIMARY_GROUP_ORDER.map((x) => x.toLowerCase()));

function inferCanonicalPrimaryGroup(groupName: string, accountGroup: string): string {
  const g = groupName.trim().toLowerCase();
  if (PRIMARY_SET.has(g)) {
    return PRIMARY_GROUP_ORDER.find((p) => p.toLowerCase() === g) ?? groupName.trim();
  }
  if (/capital|reserve|surplus|retaine|equity|drawing|profit\s*&\s*loss/.test(g)) return "Capital Account";
  if (/secured\s*loan|unsecured\s*loan|bank\s*od|bank\s*occ|overdraft|term\s*loan|cc\s*a\/c|loans?\s*\(liability\)/.test(g)) return "Loans (Liability)";
  if (/fixed\s*asset|plant|machinery|furniture|vehicle|building|land|computer|equipment|goodwill|intangible|depreciation\s*block/.test(g)) return "Fixed Assets";
  if (/investment|mutual\s*fund|shares\s*held|\bfd\b|fixed\s*deposit/.test(g)) return "Investments";
  if (/inter[-\s]?branch|branch\s*\/?\s*division|inter[-\s]?company/.test(g)) return "Branch / Divisions";
  if (/suspense/.test(g)) return "Suspense A/c";
  if (/sundry\s*debtor|bank\s*account|cash[-\s]?in[-\s]?hand|\bcash\b|stock[-\s]?in[-\s]?hand|closing\s*stock|credit\s*ledd?ger|electronic\s*credit|electronic\s*cash|gst\s*(?:itc|claiming|reversal|rcm\s*credit)|input\s*gst|deposit\s*\(asset\)|loans?\s*&\s*advances|prepaid|receivable/.test(g)) {
    return accountGroup === "LIABILITY" ? "Current Liabilities" : "Current Assets";
  }
  if (/sundry\s*creditor|china|chines|overseas\s*creditor|\bcha\b|custom\s*housing|setoff|duties?\s*&\s*taxes|provision|\b(?:tds|tcs)\b|gst\s*pay|output\s*gst|liability|payable|epf|esi|statutory|payroll/.test(g)) {
    return accountGroup === "ASSET" ? "Current Assets" : "Current Liabilities";
  }
  if (/purchase|cogs|cost\s*of\s*goods/.test(g)) return "Purchase Accounts";
  if (/sales?\s*account|revenue|turnover|export\s*sales/.test(g)) return "Sales Accounts";
  if (/direct\s*income/.test(g)) return "Direct Incomes";
  if (/indirect\s*income|other\s*income|interest\s*income|interest\s*received|discount\s*received/.test(g)) return "Indirect Incomes";
  if (/direct\s*expense|delivery\s*order|freight|customs?\s*duty|clearing|shipping|\b(?:cfs|thc)\b|handling|ocean|air\s*freight|manufacturing|job\s*work|raw\s*material|wages|loading|unloading|cartage|packing/.test(g)) return "Direct Expenses";
  if (/indirect\s*expense|bank\s*charge|bank\s*fee|rent|salary|salaries|audit|legal|professional|consult|electricity|power|utility|telephone|internet|insurance|repair|maintenance|depreciation|office|admin|conveyance|travel|commission|brokerage|misc/.test(g)) return "Indirect Expenses";

  switch (accountGroup) {
    case "ASSET": return "Current Assets";
    case "LIABILITY": return "Current Liabilities";
    case "EQUITY": return "Capital Account";
    case "REVENUE": return "Sales Accounts";
    case "EXPENSE": return "Indirect Expenses";
    default: return "Current Assets";
  }
}

interface TrialBalanceTreeNode {
  key: string;
  name: string;
  level: number;
  accountGroup: string;
  isPrimary: boolean;
  openingDr: number;
  openingCr: number;
  periodDr: number;
  periodCr: number;
  closingDr: number;
  closingCr: number;
  ledgerCount: number;
  children: TrialBalanceTreeNode[];
  ledgers: Array<{
    accountId: string;
    name: string;
    glCode: string;
    entityName: string;
    groupName: string;
    openingDr: number;
    openingCr: number;
    periodDr: number;
    periodCr: number;
    closingDr: number;
    closingCr: number;
  }>;
}

    const activeLedgerRows = ledgerRows
      .filter((r) => r.openingDr || r.openingCr || r.periodDr || r.periodCr)
      .map((r) => ({
        ...r,
        primaryGroup: inferCanonicalPrimaryGroup(r.groupName, r.accountGroup),
        openingSigned: round2(r.openingDr - r.openingCr),
      }));
    const rawTotalDr = round2(ledgerRows.reduce((s, r) => s + r.closingDr, 0));
    const rawTotalCr = round2(ledgerRows.reduce((s, r) => s + r.closingCr, 0));
    const rawDiff = round2(rawTotalDr - rawTotalCr);
    const totalOpeningDr = round2(ledgerRows.reduce((s, r) => s + r.openingDr, 0));
    const totalOpeningCr = round2(ledgerRows.reduce((s, r) => s + r.openingCr, 0));
    const openingDiff = round2(totalOpeningDr - totalOpeningCr);

    // Ensure 100% Tally-style Trial Balance match by surfacing "Difference in Opening Balances" on shorter side
    if (Math.abs(rawDiff) > 0.01) {
      const diffAbs = Math.abs(rawDiff);
      const isDrShort = rawDiff < 0;
      activeLedgerRows.push({
        accountId: "__opening_diff__",
        entityId: "",
        glCode: "DIFF-OP",
        name: "Difference in Opening Balances",
        entityName: "Auto Reconciliation",
        accountGroup: isDrShort ? "ASSET" : "LIABILITY",
        groupName: "Difference in Opening Balances",
        primaryGroup: "Suspense A/c",
        openingDr: openingDiff < 0 ? Math.abs(openingDiff) : 0,
        openingCr: openingDiff > 0 ? openingDiff : 0,
        openingSigned: round2(-openingDiff),
        periodDr: 0,
        periodCr: 0,
        closingDr: isDrShort ? diffAbs : 0,
        closingCr: isDrShort ? 0 : diffAbs,
        closingSigned: isDrShort ? diffAbs : -diffAbs,
        monthly: [],
      });
      grpMap.set("Difference in Opening Balances", {
        groupName: "Difference in Opening Balances",
        accountGroup: isDrShort ? "ASSET" : "LIABILITY",
        openingDr: openingDiff < 0 ? Math.abs(openingDiff) : 0,
        openingCr: openingDiff > 0 ? openingDiff : 0,
        periodDr: 0,
        periodCr: 0,
        closingDr: isDrShort ? diffAbs : 0,
        closingCr: isDrShort ? 0 : diffAbs,
        ledgerCount: 1,
      });
    }
    const totalDr = round2(rawTotalDr + (rawDiff < 0 ? Math.abs(rawDiff) : 0));
    const totalCr = round2(rawTotalCr + (rawDiff > 0 ? rawDiff : 0));

    // Build parent lookup from PostgreSQL account_groups (tenant-defined Tally/SAP hierarchy)
    const parentNameByLower = new Map<string, string>();
    const natureByLower = new Map<string, string>();
    const canonicalDisplayByLower = new Map<string, string>();
    for (const grp of ds.groups) {
      const gLow = (grp.name || "").trim().toLowerCase();
      if (!gLow) continue;
      if (!canonicalDisplayByLower.has(gLow)) canonicalDisplayByLower.set(gLow, grp.name.trim());
      if (grp.nature) natureByLower.set(gLow, grp.nature);
      const pName = (grp.parent_group_name || "").trim();
      if (pName && pName.toLowerCase() !== "primary" && pName.toLowerCase() !== gLow) {
        parentNameByLower.set(gLow, pName);
      }
    }

    const resolveParentName = (groupName: string, accGroup: string): string | null => {
      const gLow = groupName.trim().toLowerCase();
      if (PRIMARY_SET.has(gLow)) return null;
      const dbParent = parentNameByLower.get(gLow);
      if (dbParent && dbParent.toLowerCase() !== gLow && dbParent.toLowerCase() !== "primary") {
        return dbParent;
      }
      const inferred = inferCanonicalPrimaryGroup(groupName, natureByLower.get(gLow) || accGroup);
      return inferred.toLowerCase() === gLow ? null : inferred;
    };

    // Build mutable tree node registry (cycle-safe)
    const nodeMap = new Map<string, TrialBalanceTreeNode>();
    const ensureNode = (displayName: string, accGroup: string): TrialBalanceTreeNode => {
      const key = displayName.trim();
      const low = key.toLowerCase();
      const existing = nodeMap.get(low);
      if (existing) return existing;
      const niceName =
        PRIMARY_GROUP_ORDER.find((p) => p.toLowerCase() === low) ??
        canonicalDisplayByLower.get(low) ??
        key;
      const node: TrialBalanceTreeNode = {
        key: niceName,
        name: niceName,
        level: 0,
        accountGroup: natureByLower.get(low) || accGroup,
        isPrimary: PRIMARY_SET.has(low),
        openingDr: 0,
        openingCr: 0,
        periodDr: 0,
        periodCr: 0,
        closingDr: 0,
        closingCr: 0,
        ledgerCount: 0,
        children: [],
        ledgers: [],
      };
      nodeMap.set(low, node);
      return node;
    };

    const childToParent = new Map<string, string>();
    const linkUpToPrimary = (startName: string, accGroup: string) => {
      let cur = startName.trim();
      const visited = new Set<string>();
      while (cur && !visited.has(cur.toLowerCase())) {
        visited.add(cur.toLowerCase());
        ensureNode(cur, accGroup);
        const parent = resolveParentName(cur, accGroup);
        if (!parent || visited.has(parent.toLowerCase())) break;
        ensureNode(parent, accGroup);
        childToParent.set(cur.toLowerCase(), parent.toLowerCase());
        cur = parent;
      }
    };

    for (const r of activeLedgerRows) {
      const grpNode = ensureNode(r.groupName, r.accountGroup);
      grpNode.ledgers.push({
        accountId: r.accountId,
        name: r.name,
        glCode: r.glCode,
        entityName: r.entityName,
        groupName: r.groupName,
        openingDr: r.openingDr,
        openingCr: r.openingCr,
        periodDr: r.periodDr,
        periodCr: r.periodCr,
        closingDr: r.closingDr,
        closingCr: r.closingCr,
      });
      linkUpToPrimary(r.groupName, r.accountGroup);
    }

    // Also attach sub-groups whose DB parent is a primary/intermediate group into parent.children
    const rootLowers: string[] = [];
    for (const [low, node] of nodeMap.entries()) {
      const pLow = childToParent.get(low);
      if (pLow && nodeMap.has(pLow) && pLow !== low) {
        nodeMap.get(pLow)!.children.push(node);
      } else {
        rootLowers.push(low);
      }
    }

    // Compute exact rolled-up totals bottom-up (cycle-safe)
    const rollup = (node: TrialBalanceTreeNode, level: number, seen: Set<string>) => {
      if (seen.has(node.name.toLowerCase())) return;
      seen.add(node.name.toLowerCase());
      node.level = level;
      let oDr = 0, oCr = 0, pDr = 0, pCr = 0, cDr = 0, cCr = 0, lCnt = node.ledgers.length;
      for (const l of node.ledgers) {
        oDr += l.openingDr;
        oCr += l.openingCr;
        pDr += l.periodDr;
        pCr += l.periodCr;
        cDr += l.closingDr;
        cCr += l.closingCr;
      }
      node.children.sort((a, b) => a.name.localeCompare(b.name));
      for (const ch of node.children) {
        rollup(ch, level + 1, seen);
        oDr += ch.openingDr;
        oCr += ch.openingCr;
        pDr += ch.periodDr;
        pCr += ch.periodCr;
        cDr += ch.closingDr;
        cCr += ch.closingCr;
        lCnt += ch.ledgerCount;
      }
      node.openingDr = round2(oDr);
      node.openingCr = round2(oCr);
      node.periodDr = round2(pDr);
      node.periodCr = round2(pCr);
      node.closingDr = round2(cDr);
      node.closingCr = round2(cCr);
      node.ledgerCount = lCnt;
    };

    const orderIdx = (nm: string) => {
      const i = PRIMARY_GROUP_ORDER.findIndex((p) => p.toLowerCase() === nm.toLowerCase());
      return i >= 0 ? i : 99;
    };

    const seenRollup = new Set<string>();
    const rootsAll = rootLowers
      .map((l) => nodeMap.get(l)!)
      .filter((n): n is TrialBalanceTreeNode => Boolean(n));
    for (const root of rootsAll) rollup(root, 0, seenRollup);

    const groupTree = rootsAll
      .filter((n) => n.ledgerCount > 0)
      .sort((a, b) => {
        const oa = orderIdx(a.name);
        const ob = orderIdx(b.name);
        return oa !== ob ? oa - ob : a.name.localeCompare(b.name);
      });

    return {
      meta,
      groupRows: Array.from(grpMap.values()).sort((a, b) => a.groupName.localeCompare(b.groupName)),
      groupTree,
      ledgerRows: activeLedgerRows,
      totals: {
        totalDr,
        totalCr,
        difference: round2(totalDr - totalCr),
      },
    };
  }

  if (mode === "cash_flow" || mode === "funds_flow") {
    const bankAccIds = new Set(ds.accounts.filter(isBankOrCashAccount).map((a) => a.id));
    const caAccs = ds.accounts.filter(isCurrentAssetAccount);
    const clAccs = ds.accounts.filter(isCurrentLiabilityAccount);

    const monthCash = INDIAN_FY_MONTHS.map((m) => ({
      idx: m.idx,
      label: m.label,
      short: m.short,
      inflow: 0,
      outflow: 0,
      nettFlow: 0,
      inflowByGroup: new Map<string, number>(),
      outflowByGroup: new Map<string, number>(),
    }));
    const mByIdx = new Map<number, (typeof monthCash)[number]>(monthCash.map((x) => [x.idx, x]));

    for (const v of postedVouchers) {
      const mn = monthNumFromIso(v.posting_date);
      const bucket = mByIdx.get(mn);
      if (!bucket) continue;
      const lines = ds.journalLinesByVoucher.get(v.id) ?? [];
      let bankNet = 0;
      for (const jl of lines) {
        if (bankAccIds.has(jl.account_id)) {
          bankNet += Number(jl.debit || 0) - Number(jl.credit || 0);
        }
      }
      if (Math.abs(bankNet) < 0.005) continue;
      const counter = lines.find((jl) => !bankAccIds.has(jl.account_id));
      const counterAcc = counter ? ds.accountById.get(counter.account_id) : undefined;
      const grpName = counterAcc ? groupLabelOfAccount(counterAcc) : v.voucher_type;
      if (bankNet > 0) {
        bucket.inflow = round2(bucket.inflow + bankNet);
        bucket.inflowByGroup.set(grpName, round2((bucket.inflowByGroup.get(grpName) ?? 0) + bankNet));
      } else {
        const out = Math.abs(bankNet);
        bucket.outflow = round2(bucket.outflow + out);
        bucket.outflowByGroup.set(grpName, round2((bucket.outflowByGroup.get(grpName) ?? 0) + out));
      }
      bucket.nettFlow = round2(bucket.inflow - bucket.outflow);
    }

    const totalCAOpening = round2(caAccs.reduce((s, a) => s + getEffectiveOpening(a), 0));
    const totalCLOpening = round2(clAccs.reduce((s, a) => s + (-getEffectiveOpening(a)), 0));
    let runningWc = round2(totalCAOpening - totalCLOpening);

    const fundsMonthly = monthCash.map((m) => {
      const caDelta = caAccs.reduce((s, a) => s + (drByAccByMonth.get(a.id)?.get(m.idx) ?? 0) - (crByAccByMonth.get(a.id)?.get(m.idx) ?? 0), 0);
      const clDelta = clAccs.reduce((s, a) => s + (crByAccByMonth.get(a.id)?.get(m.idx) ?? 0) - (drByAccByMonth.get(a.id)?.get(m.idx) ?? 0), 0);
      const wcOpen = runningWc;
      const wcClose = round2(wcOpen + caDelta - clDelta);
      runningWc = wcClose;
      const fundsFlow = round2(wcClose - wcOpen);
      return {
        month: m.label,
        short: m.short,
        idx: m.idx,
        inflow: m.inflow,
        outflow: m.outflow,
        nettFlow: m.nettFlow,
        inflowBreakdown: Array.from(m.inflowByGroup.entries()).map(([group, amount]) => ({ group, amount })),
        outflowBreakdown: Array.from(m.outflowByGroup.entries()).map(([group, amount]) => ({ group, amount })),
        wcOpening: wcOpen,
        wcClosing: wcClose,
        fundsFlow,
      };
    });

    const totalCA = round2(
      caAccs.reduce((s, a) => s + getSignedBalance(a, drByAcc.get(a.id) ?? 0, crByAcc.get(a.id) ?? 0), 0)
    );
    const totalCL = round2(
      clAccs.reduce((s, a) => s + -getSignedBalance(a, drByAcc.get(a.id) ?? 0, crByAcc.get(a.id) ?? 0), 0)
    );

    const sources = ds.accounts
      .filter((a) => ["REVENUE", "EQUITY", "LIABILITY"].includes(a.account_group))
      .map((a) => ({
        group: groupLabelOfAccount(a),
        name: a.name,
        amount: round2(Math.max(0, (crByAcc.get(a.id) ?? 0) - (drByAcc.get(a.id) ?? 0))),
      }))
      .filter((x) => x.amount > 0);
    const applications = ds.accounts
      .filter((a) => ["EXPENSE", "ASSET"].includes(a.account_group))
      .map((a) => ({
        group: groupLabelOfAccount(a),
        name: a.name,
        amount: round2(Math.max(0, (drByAcc.get(a.id) ?? 0) - (crByAcc.get(a.id) ?? 0))),
      }))
      .filter((x) => x.amount > 0);

    return {
      meta,
      monthly: fundsMonthly,
      totals: {
        inflow: round2(fundsMonthly.reduce((s, m) => s + m.inflow, 0)),
        outflow: round2(fundsMonthly.reduce((s, m) => s + m.outflow, 0)),
        nettFlow: round2(fundsMonthly.reduce((s, m) => s + m.nettFlow, 0)),
      },
      workingCapitalSummary: {
        openingCA: totalCAOpening,
        openingCL: totalCLOpening,
        openingWC: round2(totalCAOpening - totalCLOpening),
        closingCA: totalCA,
        closingCL: totalCL,
        closingWC: round2(totalCA - totalCL),
        increaseInWC: round2(totalCA - totalCL - (totalCAOpening - totalCLOpening)),
      },
      sources: sources.slice(0, 40),
      applications: applications.slice(0, 40),
    };
  }

  if (mode === "account_books") {
    // Fold posted journal movements strictly BEFORE ds.from into opening balances
    const preFromNetByAcc = new Map<string, number>();
    if (ds.from) {
      const entityScopeSql =
        ds.entities.length > 0
          ? sql`AND v.entity_id IN (${sql.join(ds.entities.map((e) => sql`${e.id}::uuid`), sql`, `)})`
          : sql``;
      const preRes = await db.execute(sql`
        SELECT
          jl.account_id::text AS account_id,
          COALESCE(SUM(jl.debit::numeric - jl.credit::numeric), 0)::float8 AS pre_net
        FROM journal_lines jl
        INNER JOIN vouchers v ON v.id = jl.voucher_id
        WHERE v.tenant_id = ${opts.tenantId}::uuid
          AND v.status = 'POSTED'
          AND v.posting_date < ${ds.from}
          ${entityScopeSql}
        GROUP BY jl.account_id
      `);
      for (const row of (preRes.rows ?? []) as Array<{ account_id: string; pre_net: number }>) {
        preFromNetByAcc.set(row.account_id, Number(row.pre_net || 0));
      }
    }
    const getAccOpening = (a: (typeof ds.accounts)[number]) =>
      round2(getEffectiveOpening(a) + (preFromNetByAcc.get(a.id) ?? 0));

    const cashBankSummary = ds.accounts
      .filter(isBankOrCashAccount)
      .map((a) => {
        const op = getAccOpening(a);
        const dr = round2(drByAcc.get(a.id) ?? 0);
        const cr = round2(crByAcc.get(a.id) ?? 0);
        const cl = round2(op + dr - cr);
        return {
          accountId: a.id,
          name: a.name,
          groupName: groupLabelOfAccount(a),
          opening: op,
          debit: dr,
          credit: cr,
          closing: cl,
          closingType: cl >= 0 ? "Dr" : "Cr",
        };
      });

    const targetGroup = (opts.groupName || "").trim().toLowerCase();
    const groupsSummary = new Map<string, { groupName: string; debit: number; credit: number; closingDr: number; closingCr: number; ledgerCount: number }>();
    for (const a of ds.accounts) {
      const gn = groupLabelOfAccount(a);
      const op = getAccOpening(a);
      const dr = round2(drByAcc.get(a.id) ?? 0);
      const cr = round2(crByAcc.get(a.id) ?? 0);
      const cl = round2(op + dr - cr);
      const g = groupsSummary.get(gn) ?? { groupName: gn, debit: 0, credit: 0, closingDr: 0, closingCr: 0, ledgerCount: 0 };
      g.debit = round2(g.debit + dr);
      g.credit = round2(g.credit + cr);
      g.closingDr = round2(g.closingDr + (cl >= 0 ? cl : 0));
      g.closingCr = round2(g.closingCr + (cl < 0 ? Math.abs(cl) : 0));
      g.ledgerCount += 1;
      groupsSummary.set(gn, g);
    }

    const groupLedgers = targetGroup
      ? ds.accounts
          .filter((a) => groupLabelOfAccount(a).toLowerCase() === targetGroup || a.account_group.toLowerCase() === targetGroup)
          .map((a) => {
            const op = getAccOpening(a);
            const dr = round2(drByAcc.get(a.id) ?? 0);
            const cr = round2(crByAcc.get(a.id) ?? 0);
            const cl = round2(op + dr - cr);
            return {
              accountId: a.id,
              name: a.name,
              groupName: groupLabelOfAccount(a),
              opening: op,
              debit: dr,
              credit: cr,
              closingDr: cl >= 0 ? cl : 0,
              closingCr: cl < 0 ? Math.abs(cl) : 0,
            };
          })
      : [];

    let selectedLedgerVouchers: Array<Record<string, unknown>> = [];
    let selectedLedgerSummary = { name: "", openingBalance: 0, currentDr: 0, currentCr: 0, closingBalance: 0, bills: [] as BillAllocation[] };
    const matchedLedger = opts.ledgerId
      ? ds.accountById.get(opts.ledgerId)
      : opts.ledgerName
        ? ds.accounts.find((a) => a.name.trim().toLowerCase() === opts.ledgerName!.trim().toLowerCase())
        : undefined;

    if (matchedLedger) {
      const op = getAccOpening(matchedLedger);
      let running = op;
      const hits = ds.journalLines
        .filter((jl) => jl.account_id === matchedLedger.id && postedIds.has(jl.voucher_id))
        .map((jl) => ({ jl, v: vchMap.get(jl.voucher_id)! }))
        .filter((x) => Boolean(x.v))
        .sort((a, b) => a.v.posting_date.localeCompare(b.v.posting_date));
      let cDr = 0;
      let cCr = 0;
      selectedLedgerVouchers = hits.map(({ jl, v }) => {
        const dr = Number(jl.debit || 0);
        const cr = Number(jl.credit || 0);
        cDr += dr;
        cCr += cr;
        running = round2(running + dr - cr);
        const other = (ds.journalLinesByVoucher.get(v.id) ?? []).find((o) => o.account_id !== matchedLedger.id);
        return {
          voucherId: v.id,
          postingDate: v.posting_date,
          particulars: other ? ds.accountById.get(other.account_id)?.name || v.party_name : v.party_name || v.voucher_type,
          voucherType: v.voucher_type,
          voucherNumber: v.voucher_number,
          debit: round2(dr),
          credit: round2(cr),
          runningBalance: running,
          gstin: v.party_gstin || "",
          reconStatus: v.gst_recon_status || "",
          narration: v.narration || "",
        };
      });
      selectedLedgerSummary = {
        name: matchedLedger.name,
        openingBalance: round2(op),
        currentDr: round2(cDr),
        currentCr: round2(cCr),
        closingBalance: running,
        bills: ds.bills.filter((b) => b.account_id === matchedLedger.id || b.party_name.trim().toLowerCase() === matchedLedger.name.trim().toLowerCase()),
      };
    }

    const abQuery = (opts.search || "").trim();
    const filteredCashBank = abQuery
      ? cashBankSummary
          .map((c) => ({ c, s: fuzzyScoreText(abQuery, c.name, c.groupName) }))
          .filter((x) => x.s > 0)
          .sort((a, b) => b.s - a.s || a.c.name.localeCompare(b.c.name))
          .map((x) => x.c)
      : cashBankSummary;
    const filteredGroups = abQuery
      ? Array.from(groupsSummary.values())
          .map((g) => ({ g, s: fuzzyScoreText(abQuery, g.groupName) }))
          .filter((x) => x.s > 0)
          .sort((a, b) => b.s - a.s || a.g.groupName.localeCompare(b.g.groupName))
          .map((x) => x.g)
      : Array.from(groupsSummary.values()).sort((a, b) => a.groupName.localeCompare(b.groupName));
    const filteredLedgers = abQuery
      ? ds.accounts
          .map((a) => ({
            a,
            s: fuzzyScoreText(abQuery, a.name, `${a.gl_code || ""} ${groupLabelOfAccount(a)} ${a.account_group}`),
          }))
          .filter((x) => x.s > 0)
          .sort((a, b) => b.s - a.s || a.a.name.localeCompare(b.a.name))
          .map(({ a }) => ({ id: a.id, name: a.name, groupName: groupLabelOfAccount(a), accountGroup: a.account_group }))
      : [...ds.accounts]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((a) => ({ id: a.id, name: a.name, groupName: groupLabelOfAccount(a), accountGroup: a.account_group }));

    return {
      meta,
      cashBankSummary: filteredCashBank,
      groups: filteredGroups,
      groupLedgers,
      ledgers: filteredLedgers,
      selectedLedger: selectedLedgerSummary,
      selectedLedgerVouchers,
    };
  }

  if (mode === "register_monthly" || mode === "register_columnar") {
    const vType = (opts.voucherType || "ALL").toUpperCase();
    const q = (opts.search || "").trim().toLowerCase();
    const typeFiltered = ds.vouchers.filter((v) => {
      if (vType !== "ALL" && vType !== "CASH_BOOK" && v.voucher_type !== vType) return false;
      if (opts.hideCancelled && v.status === "CANCELLED") return false;
      if (q && !`${v.voucher_number} ${v.party_name} ${v.narration} ${v.supplier_invoice_no} ${v.party_gstin}`.toLowerCase().includes(q)) return false;
      return true;
    });

    if (mode === "register_monthly") {
      const valueTypes = new Set([
        "SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE",
        "RECEIPT", "PAYMENT", "CONTRA", "JOURNAL", "EXPENSE",
        "STOCK_JOURNAL", "MANUFACTURING", "BANK", "PAYROLL", "INTER_BRANCH", "CASH_BOOK",
      ]);
      const isValueMode = valueTypes.has(vType);
      const isCreditSide = vType === "SALES" || vType === "DEBIT_NOTE" || vType === "RECEIPT" || vType === "CONTRA";
      const isBothSides = ["JOURNAL", "STOCK_JOURNAL", "MANUFACTURING", "BANK", "INTER_BRANCH"].includes(vType);
      let runningClose = 0;
      const monthly = INDIAN_FY_MONTHS.map((m) => {
        const mVchs = typeFiltered.filter((v) => monthNumFromIso(v.posting_date) === m.idx);
        const totalCount = mVchs.length;
        const cancelledCount = mVchs.filter((v) => v.status === "CANCELLED").length;
        const activeVchs = mVchs.filter((v) => postedIds.has(v.id));
        const activeSum = round2(activeVchs.reduce((s, v) => s + Number(v.total_amount || 0), 0));
        const drVal = isValueMode && (isBothSides || !isCreditSide) ? activeSum : 0;
        const crVal = isValueMode && (isBothSides || isCreditSide) ? activeSum : 0;
        runningClose = round2(runningClose + (isCreditSide ? crVal : drVal));
        return {
          month: m.label,
          short: m.short,
          monthIdx: m.idx,
          totalVouchers: totalCount,
          cancelledVouchers: cancelledCount,
          debit: drVal,
          credit: crVal,
          closingBalance: runningClose,
          closingType: isBothSides ? "" : isCreditSide ? "Cr" : "Dr",
        };
      });
      return {
        meta,
        voucherType: vType,
        displayMode: isValueMode ? "VALUE" : "COUNT",
        monthly,
        totals: {
          totalVouchers: monthly.reduce((s, m) => s + m.totalVouchers, 0),
          cancelledVouchers: monthly.reduce((s, m) => s + m.cancelledVouchers, 0),
          debit: round2(monthly.reduce((s, m) => s + m.debit, 0)),
          credit: round2(monthly.reduce((s, m) => s + m.credit, 0)),
          closingBalance: runningClose,
        },
      };
    }

    const enriched = typeFiltered
      .sort((a, b) => a.posting_date.localeCompare(b.posting_date))
      .slice(0, opts.limit || 250)
      .map((v) => enrichVoucherRow(v, ds));

    const dynamicLedgerCols = Array.from(
      new Set(enriched.flatMap((r) => Object.keys(r.ledgerBreakdown)))
    ).slice(0, 18);

    return {
      meta,
      voucherType: vType,
      rows: enriched,
      dynamicLedgerCols,
      totals: {
        count: enriched.length,
        debit: round2(enriched.reduce((s, r) => s + r.debitAmount, 0)),
        credit: round2(enriched.reduce((s, r) => s + r.creditAmount, 0)),
        taxable: round2(enriched.reduce((s, r) => s + r.taxableAmount, 0)),
        gst: round2(enriched.reduce((s, r) => s + r.gstAmount, 0)),
        total: round2(enriched.reduce((s, r) => s + r.totalAmount, 0)),
        grossProfit: round2(enriched.reduce((s, r) => s + r.grossProfit, 0)),
      },
    };
  }

  if (mode === "outstandings") {
    const billsReceivable: Array<{
      voucherId: string;
      date: string;
      refNo: string;
      partyName: string;
      openingAmount: number;
      pendingAmount: number;
      dueOn: string;
      overdueDays: number;
      entityName: string;
    }> = [];
    const billsPayable: Array<{
      voucherId: string;
      date: string;
      refNo: string;
      partyName: string;
      openingAmount: number;
      pendingAmount: number;
      dueOn: string;
      overdueDays: number;
      entityName: string;
    }> = [];

    const allocatedVchIds = new Set<string>();
    const billAgg = new Map<
      string,
      { voucherId: string; entityId: string; partyName: string; billName: string; date: string; dueDate: string; dr: number; cr: number }
    >();
    for (const b of ds.bills) {
      const bv = b.voucher_id ? vchMap.get(b.voucher_id) : undefined;
      if (bv && bv.status !== "POSTED") continue;
      if (b.voucher_id) allocatedVchIds.add(b.voucher_id);
      const k = `${b.entity_id}::${(b.party_name || "").trim().toLowerCase()}::${(b.bill_name || "").trim().toLowerCase()}`;
      const cur = billAgg.get(k) ?? {
        voucherId: b.voucher_id,
        entityId: b.entity_id,
        partyName: b.party_name || "Party",
        billName: b.bill_name,
        date: b.bill_date || bv?.posting_date || "",
        dueDate: b.due_date || bv?.due_date || b.bill_date || bv?.posting_date || "",
        dr: 0,
        cr: 0,
      };
      const amt = Math.abs(Number(b.amount || 0));
      if (b.dr_cr === "DR") cur.dr += amt;
      else cur.cr += amt;
      billAgg.set(k, cur);
    }

    for (const item of billAgg.values()) {
      const diff = round2(item.dr - item.cr);
      if (Math.abs(diff) <= 0.01) continue;
      const due = item.dueDate && item.dueDate !== "N/A" ? item.dueDate : item.date || ds.asOfDate;
      const entry = {
        voucherId: item.voucherId,
        date: item.date || due,
        refNo: item.billName,
        partyName: item.partyName,
        openingAmount: round2(Math.max(item.dr, item.cr)),
        pendingAmount: Math.abs(diff),
        dueOn: due,
        overdueDays: daysBetween(due, ds.asOfDate),
        entityName: ds.entityById.get(item.entityId)?.name || "",
      };
      if (diff > 0) billsReceivable.push(entry);
      else billsPayable.push(entry);
    }

    // Also include unallocated posted SALES / PURCHASE / EXPENSE bills so manual invoices without bill_allocations never vanish
    for (const v of postedVouchers) {
      if (allocatedVchIds.has(v.id)) continue;
      const pending = round2(Number(v.total_amount || 0) - Number(v.paid_amount || 0));
      if (pending <= 0.01) continue;
      const due = v.due_date && v.due_date !== "N/A" ? v.due_date : v.posting_date;
      if (v.voucher_type === "SALES") {
        billsReceivable.push({
          voucherId: v.id,
          date: v.posting_date,
          refNo: v.voucher_number,
          partyName: v.party_name || "Customer",
          openingAmount: round2(Number(v.total_amount || 0)),
          pendingAmount: pending,
          dueOn: due,
          overdueDays: daysBetween(due, ds.asOfDate),
          entityName: ds.entityById.get(v.entity_id)?.name || "",
        });
      } else if (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") {
        billsPayable.push({
          voucherId: v.id,
          date: v.posting_date,
          refNo: v.supplier_invoice_no || v.voucher_number,
          partyName: v.party_name || "Vendor",
          openingAmount: round2(Number(v.total_amount || 0)),
          pendingAmount: pending,
          dueOn: due,
          overdueDays: daysBetween(due, ds.asOfDate),
          entityName: ds.entityById.get(v.entity_id)?.name || "",
        });
      }
    }

    // Gross Debit AND Gross Credit per party (NEVER netted — matching reference Group Outstandings screenshot!)
    const debtorGross = new Map<string, { partyName: string; debit: number; credit: number; bills: Array<Record<string, unknown>> }>();
    const creditorGross = new Map<string, { partyName: string; debit: number; credit: number; bills: Array<Record<string, unknown>> }>();

    for (const v of postedVouchers) {
      const pName = (v.party_name || "").trim();
      if (!pName) continue;
      const openAmt = round2(Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)));
      if (v.voucher_type === "SALES" && openAmt > 0) {
        const row = debtorGross.get(pName) ?? { partyName: pName, debit: 0, credit: 0, bills: [] };
        row.debit = round2(row.debit + openAmt);
        row.bills.push({ date: v.posting_date, refNo: v.voucher_number, opening: Number(v.total_amount || 0), pending: openAmt, drCr: "Dr", dueOn: v.due_date || v.posting_date, overdueDays: daysBetween(v.due_date || v.posting_date, ds.asOfDate) });
        debtorGross.set(pName, row);
      } else if (v.voucher_type === "CREDIT_NOTE" && openAmt > 0) {
        const row = debtorGross.get(pName) ?? { partyName: pName, debit: 0, credit: 0, bills: [] };
        row.credit = round2(row.credit + openAmt);
        row.bills.push({ date: v.posting_date, refNo: `CN ${v.voucher_number}`, opening: Number(v.total_amount || 0), pending: openAmt, drCr: "Cr", dueOn: "", overdueDays: 0 });
        debtorGross.set(pName, row);
      } else if (v.voucher_type === "DEBIT_NOTE" && openAmt > 0) {
        const isOutwardDn = classifyDebitNoteDirection(v) === "OUTWARD";
        if (isOutwardDn) {
          const row = debtorGross.get(pName) ?? { partyName: pName, debit: 0, credit: 0, bills: [] };
          row.debit = round2(row.debit + openAmt);
          row.bills.push({ date: v.posting_date, refNo: `DN ${v.voucher_number}`, opening: Number(v.total_amount || 0), pending: openAmt, drCr: "Dr", dueOn: v.due_date || v.posting_date, overdueDays: daysBetween(v.due_date || v.posting_date, ds.asOfDate) });
          debtorGross.set(pName, row);
        } else {
          const row = creditorGross.get(pName) ?? { partyName: pName, debit: 0, credit: 0, bills: [] };
          row.debit = round2(row.debit + openAmt);
          row.bills.push({ date: v.posting_date, refNo: `DN ${v.voucher_number}`, opening: Number(v.total_amount || 0), pending: openAmt, drCr: "Dr", dueOn: "", overdueDays: 0 });
          creditorGross.set(pName, row);
        }
      } else if (v.voucher_type === "RECEIPT" && Number(v.total_amount || 0) > 0) {
        const row = debtorGross.get(pName) ?? { partyName: pName, debit: 0, credit: 0, bills: [] };
        const unadj = round2(Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)));
        if (unadj > 0) {
          row.credit = round2(row.credit + unadj);
          row.bills.push({ date: v.posting_date, refNo: "On Account", opening: unadj, pending: unadj, drCr: "Cr", dueOn: "", overdueDays: 0 });
          debtorGross.set(pName, row);
        }
      } else if ((v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") && openAmt > 0) {
        const row = creditorGross.get(pName) ?? { partyName: pName, debit: 0, credit: 0, bills: [] };
        row.credit = round2(row.credit + openAmt);
        row.bills.push({ date: v.posting_date, refNo: v.supplier_invoice_no || v.voucher_number, opening: Number(v.total_amount || 0), pending: openAmt, drCr: "Cr", dueOn: v.due_date || v.posting_date, overdueDays: daysBetween(v.due_date || v.posting_date, ds.asOfDate) });
        creditorGross.set(pName, row);
      } else if (v.voucher_type === "PAYMENT" && Number(v.total_amount || 0) > 0) {
        const row = creditorGross.get(pName) ?? { partyName: pName, debit: 0, credit: 0, bills: [] };
        const unadj = round2(Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)));
        if (unadj > 0) {
          row.debit = round2(row.debit + unadj);
          row.bills.push({ date: v.posting_date, refNo: "On Account", opening: unadj, pending: unadj, drCr: "Dr", dueOn: "", overdueDays: 0 });
          creditorGross.set(pName, row);
        }
      }
    }

    return {
      meta,
      billsReceivable,
      billsPayable,
      groupOutstandings: {
        sundryDebtors: Array.from(debtorGross.values()).sort((a, b) => a.partyName.localeCompare(b.partyName)),
        sundryCreditors: Array.from(creditorGross.values()).sort((a, b) => a.partyName.localeCompare(b.partyName)),
      },
      totals: {
        receivableTotal: round2(billsReceivable.reduce((s, r) => s + r.pendingAmount, 0)),
        payableTotal: round2(billsPayable.reduce((s, r) => s + r.pendingAmount, 0)),
        debtorsDr: round2(Array.from(debtorGross.values()).reduce((s, r) => s + r.debit, 0)),
        debtorsCr: round2(Array.from(debtorGross.values()).reduce((s, r) => s + r.credit, 0)),
        creditorsDr: round2(Array.from(creditorGross.values()).reduce((s, r) => s + r.debit, 0)),
        creditorsCr: round2(Array.from(creditorGross.values()).reduce((s, r) => s + r.credit, 0)),
      },
    };
  }

  if (mode === "statistics") {
    const standardVoucherLabels = [
      "CONTRA", "CREDIT_NOTE", "DEBIT_NOTE", "JOURNAL", "MANUFACTURING", "PAYMENT",
      "PHYSICAL_STOCK", "PURCHASE", "PURCHASE_ORDER", "RECEIPT", "SALES", "SALES_ORDER",
      "STOCK_JOURNAL", "EXPENSE", "BANK", "PAYROLL", "INTER_BRANCH",
    ];
    const typeCounts = new Map<string, { voucherType: string; total: number; cancelled: number; optional: number; postDated: number }>();
    for (const vt of standardVoucherLabels) {
      typeCounts.set(vt, { voucherType: vt, total: 0, cancelled: 0, optional: 0, postDated: 0 });
    }
    const todayIso = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    for (const v of ds.vouchers) {
      const entry = typeCounts.get(v.voucher_type) ?? { voucherType: v.voucher_type, total: 0, cancelled: 0, optional: 0, postDated: 0 };
      entry.total += 1;
      if (v.status === "CANCELLED") entry.cancelled += 1;
      if (v.status === "OPTIONAL") entry.optional += 1;
      if (v.posting_date > todayIso) entry.postDated += 1;
      typeCounts.set(v.voucher_type, entry);
    }

    const totalVouchers = ds.vouchers.length;
    const totalCancelled = ds.vouchers.filter((v) => v.status === "CANCELLED").length;
    const currencies = Array.from(new Set(["INR", ...ds.vouchers.map((v) => (v.currency_code || "INR").toUpperCase())]));

    return {
      meta,
      typesOfVouchers: Array.from(typeCounts.values()).sort((a, b) => a.voucherType.localeCompare(b.voucherType)),
      totalVouchers,
      totalCancelled,
      typesOfAccounts: [
        { key: "groups", label: "Groups", count: ds.groups.length || new Set(ds.accounts.map(groupLabelOfAccount)).size, records: ds.groups.map((g) => ({ name: g.name, sub: g.parent_group_name || g.nature })) },
        { key: "ledgers", label: "Ledgers", count: ds.accounts.length, records: ds.accounts.map((a) => ({ name: a.name, sub: groupLabelOfAccount(a) })) },
        { key: "stock_groups", label: "Stock Groups", count: ds.stockGroupRows.length, records: ds.stockGroupRows.map((g) => ({ name: g.name, sub: `HSN ${g.default_hsn_code || "—"} • ${g.default_gst_rate}%` })) },
        { key: "stock_categories", label: "Stock Categories", count: ds.stockCategoryRows.length, records: ds.stockCategoryRows.map((c) => ({ name: c.name, sub: c.parent_category_name || "Primary" })) },
        { key: "stock_items", label: "Stock Items", count: ds.items.length, records: ds.items.map((i) => ({ name: i.name, sub: `HSN ${i.hsn_code} • ${i.qty_on_hand} ${i.unit}` })) },
        { key: "voucher_types", label: "Voucher Types", count: ds.voucherTypeRows.length || standardVoucherLabels.length, records: ds.voucherTypeRows.map((vt) => ({ name: vt.name, sub: vt.parent_type })) },
        { key: "units", label: "Units", count: ds.unitRows.length, records: ds.unitRows.map((u) => ({ name: u.symbol, sub: u.uqc_code })) },
        { key: "currencies", label: "Currencies", count: currencies.length, records: currencies.map((c) => ({ name: c, sub: c === "INR" ? "Base Currency" : "Forex" })) },
      ],
    };
  }

  if (mode === "inventory_books" || mode === "inventory_statements") {
    const linesByItemId = new Map<string, VoucherInventoryLine[]>();
    const linesByItemName = new Map<string, VoucherInventoryLine[]>();
    for (const l of ds.invLines) {
      if (!postedIds.has(l.voucher_id)) continue;
      if (l.item_id) {
        const arr = linesByItemId.get(l.item_id) ?? [];
        arr.push(l);
        linesByItemId.set(l.item_id, arr);
      }
      const key = l.item_name.trim().toLowerCase();
      const arr2 = linesByItemName.get(key) ?? [];
      arr2.push(l);
      linesByItemName.set(key, arr2);
    }

    const unitById = new Map(ds.unitRows.map((u) => [u.id, u.symbol || ""]));
    // Query movements strictly after `ds.to` so closingQty reflects the selected period end rather than today's live qty_on_hand!
    const postPeriodDeltaByItem = new Map<string, number>();
    const futureVchIdsRes =
      ds.to < "2030-03-31"
        ? await db
            .select({
              itemId: voucherInventoryLines.item_id,
              dir: voucherInventoryLines.entry_direction,
              qty: voucherInventoryLines.qty,
              unit: voucherInventoryLines.unit_code,
              physDiff: voucherInventoryLines.phys_diff_qty,
            })
            .from(voucherInventoryLines)
            .innerJoin(vouchers, eq(vouchers.id, voucherInventoryLines.voucher_id))
            .where(
              and(
                eq(voucherInventoryLines.tenant_id, opts.tenantId),
                ...(opts.entityIds?.length ? [inArray(voucherInventoryLines.entity_id, opts.entityIds)] : []),
                eq(vouchers.status, "POSTED"),
                ne(voucherInventoryLines.entry_direction, "NONE"),
                gte(vouchers.posting_date, (() => {
                  const d = new Date(`${ds.to}T00:00:00Z`);
                  d.setUTCDate(d.getUTCDate() + 1);
                  return d.toISOString().slice(0, 10);
                })())
              )
            )
        : [];
    for (const fm of futureVchIdsRes) {
      if (!fm.itemId) continue;
      const itMeta = ds.itemById.get(fm.itemId);
      const baseQ = toBaseQtyForItem(Number(fm.qty || 0), fm.unit, itMeta?.unit);
      if (fm.dir === "IN") {
        postPeriodDeltaByItem.set(fm.itemId, (postPeriodDeltaByItem.get(fm.itemId) ?? 0) + baseQ);
      } else if (fm.dir === "OUT") {
        postPeriodDeltaByItem.set(fm.itemId, (postPeriodDeltaByItem.get(fm.itemId) ?? 0) - baseQ);
      } else if (fm.dir === "PHYS") {
        const pd = Number(fm.physDiff || 0);
        postPeriodDeltaByItem.set(fm.itemId, (postPeriodDeltaByItem.get(fm.itemId) ?? 0) + pd);
      }
    }

    const postDateNext = (() => {
      const d = new Date(`${ds.to}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1);
      return d.toISOString().slice(0, 10);
    })();
    const futureDirectMovs =
      ds.to < "2030-03-31"
        ? await db
            .select({
              itemId: inventoryMovements.item_id,
              movType: inventoryMovements.movement_type,
              qty: inventoryMovements.qty,
              unit: inventoryMovements.unit_code,
              physDiff: inventoryMovements.batch_phys_diff,
            })
            .from(inventoryMovements)
            .where(
              and(
                eq(inventoryMovements.tenant_id, opts.tenantId),
                ...(opts.entityIds?.length ? [inArray(inventoryMovements.entity_id, opts.entityIds)] : []),
                isNull(inventoryMovements.voucher_id),
                gte(inventoryMovements.movement_date, postDateNext)
              )
            )
        : [];
    for (const fm of futureDirectMovs) {
      if (!fm.itemId) continue;
      const itMeta = ds.itemById.get(fm.itemId);
      const baseQ = toBaseQtyForItem(Number(fm.qty || 0), fm.unit, itMeta?.unit);
      if (fm.movType === "INWARD") {
        postPeriodDeltaByItem.set(fm.itemId, (postPeriodDeltaByItem.get(fm.itemId) ?? 0) + baseQ);
      } else if (fm.movType === "OUTWARD") {
        postPeriodDeltaByItem.set(fm.itemId, (postPeriodDeltaByItem.get(fm.itemId) ?? 0) - baseQ);
      } else if (fm.movType === "PHYSICAL_ADJUST") {
        postPeriodDeltaByItem.set(fm.itemId, (postPeriodDeltaByItem.get(fm.itemId) ?? 0) + Number(fm.physDiff || 0));
      }
    }

    const estAltByItem = new Map<string, { inward: boolean; outward: boolean }>();
    try {
      const estRows = await db
        .select({
          itemId: inventoryMovements.item_id,
          movType: inventoryMovements.movement_type,
          unitQuantities: inventoryMovements.unit_quantities,
        })
        .from(inventoryMovements)
        .where(
          and(
            eq(inventoryMovements.tenant_id, opts.tenantId),
            ...(opts.entityIds?.length ? [inArray(inventoryMovements.entity_id, opts.entityIds)] : []),
            sql`${inventoryMovements.unit_quantities} LIKE '%_altEstimated":true%'`
          )
        )
        .limit(5000);
      for (const er of estRows) {
        if (!er.itemId) continue;
        const cur = estAltByItem.get(er.itemId) ?? { inward: false, outward: false };
        if (er.movType === "INWARD") cur.inward = true;
        if (er.movType === "OUTWARD") cur.outward = true;
        estAltByItem.set(er.itemId, cur);
      }
    } catch {
      // non-blocking badge lookup
    }

    const stockList = ds.items.map((it) => {
      const iLines = (linesByItemId.get(it.id) ?? linesByItemName.get(it.name.trim().toLowerCase()) ?? []).filter(
        (l) => l.entry_direction !== "NONE"
      );
      const rates = getItemRates(it, iLines, vchMap);
      const valMethod = (opts.valuationMethod || "AVG_COST").toUpperCase();
      const inwardQty = round4(
        iLines.reduce((s, l) => {
          if (l.entry_direction === "IN") return s + toBaseQtyForItem(Number(l.qty || 0), l.unit_code, it.unit);
          if (l.entry_direction === "PHYS" && Number(l.phys_diff_qty || 0) > 0) return s + Number(l.phys_diff_qty || 0);
          return s;
        }, 0)
      );
      const inwardVal = iLines
        .filter((l) => l.entry_direction === "IN" || (l.entry_direction === "PHYS" && Number(l.phys_diff_qty || 0) > 0))
        .reduce((s, l) => s + Math.abs(Number(l.taxable_amount || 0)), 0);
      const outwardQty = round4(
        iLines.reduce((s, l) => {
          if (l.entry_direction === "OUT") return s + toBaseQtyForItem(Number(l.qty || 0), l.unit_code, it.unit);
          if (l.entry_direction === "PHYS" && Number(l.phys_diff_qty || 0) < 0) return s + Math.abs(Number(l.phys_diff_qty || 0));
          return s;
        }, 0)
      );
      const outwardVal = iLines
        .filter((l) => l.entry_direction === "OUT" || (l.entry_direction === "PHYS" && Number(l.phys_diff_qty || 0) < 0))
        .reduce((s, l) => s + Math.abs(Number(l.taxable_amount || 0)), 0);
      const masterQty = Number(it.qty_on_hand || 0);
      // Roll back strictly post-period movements so Closing Qty accurately reflects `opts.to` (even when Closing Qty === 0!)
      const qty = round4(masterQty - (postPeriodDeltaByItem.get(it.id) ?? 0));
      const effCost =
        valMethod === "LAST_PURCHASE"
          ? rates.lpc || Number(it.avg_cost || 0)
          : valMethod === "STANDARD_COST"
            ? Number(it.avg_cost || 0) || rates.avgPurchCost
            : rates.avgPurchCost || Number(it.avg_cost || 0) || (inwardQty > 0 ? round2(inwardVal / inwardQty) : 0);

      // Ageing bucket calculations from inward vouchers
      const buckets = opts.ageingBuckets?.length ? opts.ageingBuckets : [45, 90, 180];
      const bMap = { b0Qty: 0, b0Val: 0, b1Qty: 0, b1Val: 0, b2Qty: 0, b2Val: 0, b3Qty: 0, b3Val: 0 };
      if (qty > 0) {
        let remaining = qty;
        const sortedIn = iLines
          .filter((l) => l.entry_direction === "IN")
          .sort((a, b) => (vchMap.get(b.voucher_id)?.posting_date || "").localeCompare(vchMap.get(a.voucher_id)?.posting_date || ""));
        for (const il of sortedIn) {
          if (remaining <= 0) break;
          const take = Math.min(remaining, toBaseQtyForItem(Number(il.qty || 0), il.unit_code, it.unit));
          const age = daysBetween(vchMap.get(il.voucher_id)?.posting_date || ds.asOfDate, ds.asOfDate);
          const v = round2(take * (Number(il.taxable_amount || 0) > 0 && Number(il.qty || 0) > 0 ? Math.abs(Number(il.taxable_amount)) / Math.max(0.0001, toBaseQtyForItem(Number(il.qty || 0), il.unit_code, it.unit)) : Number(il.rate || 0) || effCost));
          if (age < buckets[0]) { bMap.b0Qty += take; bMap.b0Val += v; }
          else if (age <= buckets[1]) { bMap.b1Qty += take; bMap.b1Val += v; }
          else if (age <= buckets[2]) { bMap.b2Qty += take; bMap.b2Val += v; }
          else { bMap.b3Qty += take; bMap.b3Val += v; }
          remaining -= take;
        }
        if (remaining > 0) {
          bMap.b3Qty += remaining;
          bMap.b3Val += round2(remaining * effCost);
        }
      }

      const inwardAltQty = round4(iLines.filter((l) => l.entry_direction === "IN").reduce((s, l) => s + Number(l.alt_qty || 0), 0));
      const outwardAltQty = round4(iLines.filter((l) => l.entry_direction === "OUT").reduce((s, l) => s + Number(l.alt_qty || 0), 0));
      const cleanDisplayUnit = (raw?: string | null) =>
        String(raw || "")
          .replace(/[\u0000-\u001F\u007F]+/g, "")
          .replace(/\bnot applicable\b/gi, "")
          .trim();
      const rawAltUnitLabel =
        iLines.map((l) => cleanDisplayUnit(l.alt_unit_code)).find(Boolean) ||
        (it.additional_unit_id ? cleanDisplayUnit(unitById.get(it.additional_unit_id)) : "");
      const altUnitLabel = rawAltUnitLabel;
      const openingQty = round4(qty - inwardQty + outwardQty);
      const openingRate = round2(Number(it.avg_cost || 0) || effCost);
      const openingVal = round2(Math.max(0, openingQty) * openingRate);
      const closingAltQty = round4(Math.max(0, inwardAltQty - outwardAltQty));

      return {
        id: it.id,
        name: it.name,
        sku: it.sku,
        hsnCode: it.hsn_code || "",
        gstRate: Number(it.gst_rate || 0),
        unit: cleanDisplayUnit(it.unit) || "PCS",
        altUnit: altUnitLabel,
        groupName: it.stock_group_name || "Primary",
        categoryName: it.stock_category_name || "Primary",
        qtyOnHand: qty,
        openingQty,
        openingRate,
        openingVal,
        avgCost: round2(effCost),
        lpc: rates.lpc,
        stdSellingPrice: rates.avgSalePrice,
        closingValue: qty > 0 && effCost > 0 ? round2(qty * effCost) : 0,
        closingAltQty,
        reorderLevel: Number(it.reorder_level || 0),
        inwardQty: round2(inwardQty),
        inwardAltQty: round2(inwardAltQty),
        inwardAltEstimated: Boolean(estAltByItem.get(it.id)?.inward),
        inwardEffRate: inwardQty > 0 ? round2(inwardVal / inwardQty) : 0,
        inwardVal: round2(inwardVal),
        outwardQty: round2(outwardQty),
        outwardAltQty: round2(outwardAltQty),
        outwardAltEstimated: Boolean(estAltByItem.get(it.id)?.outward),
        closingAltEstimated: Boolean(estAltByItem.get(it.id)?.inward || estAltByItem.get(it.id)?.outward),
        outwardEffRate: outwardQty > 0 ? round2(outwardVal / outwardQty) : 0,
        outwardVal: round2(outwardVal),
        lastPurchDate: rates.lastPurchDate,
        lastPurchParty: rates.lastPurchParty,
        lastPurchQty: rates.lastPurchQty,
        lastSaleDate: rates.lastSaleDate,
        lastSaleParty: rates.lastSaleParty,
        lastSaleQty: rates.lastSaleQty,
        ageing: {
          b0Qty: round2(bMap.b0Qty), b0Val: round2(bMap.b0Val),
          b1Qty: round2(bMap.b1Qty), b1Val: round2(bMap.b1Val),
          b2Qty: round2(bMap.b2Qty), b2Val: round2(bMap.b2Val),
          b3Qty: round2(bMap.b3Qty), b3Val: round2(bMap.b3Val),
        },
      };
    });

    const targetItem = opts.stockItemId
      ? ds.itemById.get(opts.stockItemId)
      : opts.stockItemName
        ? ds.items.find((i) => i.name.trim().toLowerCase() === opts.stockItemName!.trim().toLowerCase())
        : undefined;

    let selectedItemMonthly: Array<Record<string, unknown>> = [];
    let selectedItemVouchers: Array<Record<string, unknown>> = [];
    let stockQuery360: Record<string, unknown> | null = null;
    let itemMovementSuppliers: Array<Record<string, unknown>> = [];
    let itemMovementBuyers: Array<Record<string, unknown>> = [];

    if (targetItem) {
      const metaItem = stockList.find((s) => s.id === targetItem.id);
      const iLines = (linesByItemId.get(targetItem.id) ?? linesByItemName.get(targetItem.name.trim().toLowerCase()) ?? [])
        .filter((l) => l.entry_direction !== "NONE")
        .sort((a, b) => (vchMap.get(a.voucher_id)?.posting_date || "").localeCompare(vchMap.get(b.voucher_id)?.posting_date || ""));
      let runQty = Number(metaItem?.openingQty || 0);
      const effCost = Number(targetItem.avg_cost || 0);
      const lineInOut = (l: VoucherInventoryLine) => {
        if (l.entry_direction === "IN") return { inQ: toBaseQtyForItem(Number(l.qty || 0), l.unit_code, targetItem.unit), outQ: 0 };
        if (l.entry_direction === "OUT") return { inQ: 0, outQ: toBaseQtyForItem(Number(l.qty || 0), l.unit_code, targetItem.unit) };
        if (l.entry_direction === "PHYS") {
          const d = Number(l.phys_diff_qty || 0);
          return d >= 0 ? { inQ: d, outQ: 0 } : { inQ: 0, outQ: Math.abs(d) };
        }
        return { inQ: 0, outQ: 0 };
      };
      selectedItemMonthly = INDIAN_FY_MONTHS.map((m) => {
        const mLines = iLines.filter((l) => monthNumFromIso(vchMap.get(l.voucher_id)?.posting_date || "") === m.idx);
        const inQ = mLines.reduce((s, l) => s + lineInOut(l).inQ, 0);
        const inV = mLines.filter((l) => lineInOut(l).inQ > 0).reduce((s, l) => s + Math.abs(Number(l.taxable_amount || 0)), 0);
        const outQ = mLines.reduce((s, l) => s + lineInOut(l).outQ, 0);
        const outV = mLines.filter((l) => lineInOut(l).outQ > 0).reduce((s, l) => s + Math.abs(Number(l.taxable_amount || 0)), 0);
        runQty = round4(runQty + inQ - outQ);
        return {
          month: m.label,
          short: m.short,
          inQty: round4(inQ), inVal: round2(inV),
          outQty: round4(outQ), outVal: round2(outV),
          closeQty: runQty, closeVal: round2(Math.max(0, runQty) * effCost),
        };
      });

      let vRunQ = Number(metaItem?.openingQty || 0);
      selectedItemVouchers = iLines.map((l) => {
        const v = vchMap.get(l.voucher_id);
        const { inQ, outQ } = lineInOut(l);
        vRunQ = round4(vRunQ + inQ - outQ);
        return {
          voucherId: l.voucher_id,
          date: v?.posting_date || "",
          particulars: v?.party_name || v?.voucher_type || "",
          voucherType: v?.voucher_type || "",
          voucherNo: v?.voucher_number || "",
          inQty: round4(inQ), inVal: inQ > 0 ? Math.abs(Number(l.taxable_amount || 0)) : 0,
          outQty: round4(outQ), outVal: outQ > 0 ? Math.abs(Number(l.taxable_amount || 0)) : 0,
          closeQty: vRunQ, closeVal: round2(Math.max(0, vRunQ) * effCost),
          godownName: l.godown_name || "Main Location",
          batchName: l.batch_name || "Primary Batch",
          rate: Number(l.rate || 0),
        };
      });

      const supMap = new Map<string, { party: string; qty: number; val: number }>();
      const buyMap = new Map<string, { party: string; qty: number; val: number }>();
      for (const l of iLines) {
        const party = vchMap.get(l.voucher_id)?.party_name || "Party";
        const q = Number(l.qty || 0);
        const val = Math.abs(Number(l.taxable_amount || 0));
        if (l.entry_direction === "IN") {
          const s = supMap.get(party) ?? { party, qty: 0, val: 0 };
          s.qty = round2(s.qty + q); s.val = round2(s.val + val);
          supMap.set(party, s);
        } else if (l.entry_direction === "OUT") {
          const b = buyMap.get(party) ?? { party, qty: 0, val: 0 };
          b.qty = round2(b.qty + q); b.val = round2(b.val + val);
          buyMap.set(party, b);
        }
      }
      itemMovementSuppliers = Array.from(supMap.values()).map((x) => ({ ...x, effRate: x.qty > 0 ? round2(x.val / x.qty) : 0 }));
      itemMovementBuyers = Array.from(buyMap.values()).map((x) => ({ ...x, effRate: x.qty > 0 ? round2(x.val / x.qty) : 0 }));

      const gdnMap = new Map<string, number>();
      for (const l of iLines) {
        const k = `${l.godown_name || "Main Location"}::${l.batch_name || "Primary Batch"}`;
        const { inQ, outQ } = lineInOut(l);
        gdnMap.set(k, round4((gdnMap.get(k) ?? 0) + inQ - outQ));
      }
      const sameCat = stockList.filter(
        (s) => s.id !== targetItem.id && s.categoryName === (targetItem.stock_category_name || "Primary")
      ).slice(0, 12);

      stockQuery360 = {
        ...metaItem,
        costingMethod: targetItem.costing_method || "Avg. Cost",
        marketValuationMethod: "Avg. Price",
        purchases: iLines.filter((l) => l.entry_direction === "IN").slice(-15).reverse().map((l) => ({
          date: vchMap.get(l.voucher_id)?.posting_date || "",
          party: vchMap.get(l.voucher_id)?.party_name || "",
          qty: Number(l.qty || 0),
          rate: Number(l.rate || 0),
          discPct: Number(l.discount_pct || 0),
          amount: Math.abs(Number(l.taxable_amount || 0)),
          voucherId: l.voucher_id,
        })),
        sales: iLines.filter((l) => l.entry_direction === "OUT").slice(-15).reverse().map((l) => ({
          date: vchMap.get(l.voucher_id)?.posting_date || "",
          party: vchMap.get(l.voucher_id)?.party_name || "",
          qty: Number(l.qty || 0),
          rate: Number(l.rate || 0),
          discPct: Number(l.discount_pct || 0),
          amount: Math.abs(Number(l.taxable_amount || 0)),
          voucherId: l.voucher_id,
        })),
        godowns: Array.from(gdnMap.entries()).map(([k, qty]) => {
          const [godown, batch] = k.split("::");
          return { godown, batch, qty };
        }),
        sameCategoryItems: sameCat,
      };
    }

    const godownSummaries = Array.from(
      new Set([
        "Main Location",
        ...ds.godownRows.map((g) => g.name),
        ...ds.invLines.map((l) => l.godown_name || "Main Location"),
        ...ds.invLines.map((l) => l.destination_godown_name || "").filter(Boolean),
      ])
    ).map((gName) => {
      const itemQty = new Map<string, number>();
      const itemRateFallback = new Map<string, number>();
      for (const l of ds.invLines) {
        if (!postedIds.has(l.voucher_id) || l.entry_direction === "NONE") continue;
        const itMeta = l.item_id ? ds.itemById.get(l.item_id) : undefined;
        const key = l.item_id || l.item_name;
        const srcGodown = l.godown_name || "Main Location";
        const dstGodown = (l.destination_godown_name || "").trim();
        const baseQ = toBaseQtyForItem(Number(l.qty || 0), l.unit_code, itMeta?.unit);
        const delta =
          l.entry_direction === "IN"
            ? baseQ
            : l.entry_direction === "OUT"
              ? -baseQ
              : l.entry_direction === "PHYS"
                ? Number(l.phys_diff_qty || 0)
                : 0;
        if (srcGodown === gName) {
          itemQty.set(key, round4((itemQty.get(key) ?? 0) + delta));
          if (!itemRateFallback.has(key) && Number(l.rate || 0) > 0) {
            itemRateFallback.set(key, Number(l.rate || 0));
          }
        }
        if (dstGodown && dstGodown === gName && dstGodown !== srcGodown && l.entry_direction === "OUT") {
          itemQty.set(key, round4((itemQty.get(key) ?? 0) + baseQ));
          if (!itemRateFallback.has(key) && Number(l.rate || 0) > 0) {
            itemRateFallback.set(key, Number(l.rate || 0));
          }
        }
      }
      // If Main Location has items with qty_on_hand but no voucher invLines yet, include them accurately
      if (gName === "Main Location" && itemQty.size === 0) {
        for (const it of ds.items) {
          const q = Number(it.qty_on_hand || 0);
          if (q !== 0) itemQty.set(it.id, q);
        }
      }
      const value = round2(
        Array.from(itemQty.entries()).reduce((s, [k, q]) => {
          const it = ds.itemById.get(k) ?? ds.items.find((x) => x.name === k);
          const unitCost = Number(it?.avg_cost || 0) || itemRateFallback.get(k) || 0;
          return s + (q > 0 && unitCost > 0 ? q * unitCost : 0);
        }, 0)
      );
      return {
        godownName: gName,
        itemCount: itemQty.size,
        totalQty: round2(Array.from(itemQty.values()).reduce((s, q) => s + q, 0)),
        closingValue: value,
        itemKeys: Array.from(itemQty.keys()),
      };
    });

    const transferJournalLines = ds.invLines.filter((l) => {
      const v = vchMap.get(l.voucher_id);
      return v && (v.voucher_type === "STOCK_JOURNAL" || v.voucher_type === "MANUFACTURING") && postedIds.has(v.id);
    });

    return {
      meta,
      stockList,
      stockGroups: Array.from(new Set(["Primary", ...ds.stockGroupRows.map((g) => g.name), ...stockList.map((s) => s.groupName)])),
      stockCategories: Array.from(new Set(["Primary", ...ds.stockCategoryRows.map((c) => c.name), ...stockList.map((s) => s.categoryName)])),
      godownSummaries,
      selectedItemMonthly,
      selectedItemVouchers,
      stockQuery360,
      itemMovementSuppliers,
      itemMovementBuyers,
      transferAnalysis: transferJournalLines.map((l) => ({
        voucherId: l.voucher_id,
        itemName: l.item_name,
        direction: l.entry_direction === "IN" ? "PRODUCTION_IN" : "CONSUMPTION_OUT",
        qty: Number(l.qty || 0),
        rate: Number(l.rate || 0),
        value: Math.abs(Number(l.taxable_amount || 0)),
        godown: l.godown_name || "Main Location",
      })),
      totals: {
        closingValue: round2(stockList.reduce((s, x) => s + x.closingValue, 0)),
        inwardVal: round2(stockList.reduce((s, x) => s + x.inwardVal, 0)),
        outwardVal: round2(stockList.reduce((s, x) => s + x.outwardVal, 0)),
        negativeCount: stockList.filter((x) => x.qtyOnHand < 0).length,
      },
    };
  }

  if (mode === "gst_suite") {
    const retPeriod = (opts.retPeriod || "").trim();
    const gstVchs = ds.vouchers.filter((v) => {
      if (!retPeriod) return true;
      const mm = retPeriod.slice(0, 2);
      const yyyy = retPeriod.slice(2, 6);
      if (mm.length === 2 && yyyy.length === 4) {
        return v.posting_date.startsWith(`${yyyy}-${mm}`);
      }
      return true;
    });

    const isCommercialNote = (v: Voucher) =>
      v.gst_return_section === "EXCLUDED" ||
      /COMMERCIAL_(?:CN|DN)_NO_GST/i.test(v.voucher_sub_type || "");
    const isOutwardSupplyVch = (v: Voucher) =>
      v.voucher_type === "SALES" ||
      (v.voucher_type === "CREDIT_NOTE" && !isCommercialNote(v)) ||
      (v.voucher_type === "DEBIT_NOTE" && !isCommercialNote(v) && classifyDebitNoteDirection(v) === "OUTWARD");
    const isInwardDebitNote = (v: Voucher) =>
      v.status === "POSTED" &&
      v.voucher_type === "DEBIT_NOTE" &&
      !isCommercialNote(v) &&
      v.is_eligible_for_itc !== false &&
      classifyDebitNoteDirection(v) === "INWARD";

    const salesVchs = gstVchs.filter(isOutwardSupplyVch);
    const postedSalesVchs = salesVchs.filter((v) => v.status === "POSTED");
    const inwardDebitNoteVchs = gstVchs.filter(isInwardDebitNote);
    const isGstInward = (v: Voucher) =>
      v.status === "POSTED" &&
      (v.voucher_type === "PURCHASE" || (v.voucher_type === "EXPENSE" && Number(v.gst_amount || 0) > 0));
    const purchVchs = gstVchs.filter(isGstInward);
    const isExportSale = (v: Voucher) => {
      const sec = (v.gst_return_section || "").toUpperCase();
      const country = (v.country_of_residence || "India").trim().toLowerCase();
      return (
        v.voucher_type === "SALES" &&
        v.status === "POSTED" &&
        (sec === "EXP" ||
          sec === "EXPWP" ||
          sec === "EXPWOP" ||
          sec === "SEZ" ||
          /overseas|export|sez/i.test(v.gst_registration_type || "") ||
          (v.currency_code || "INR").toUpperCase() !== "INR" ||
          /export/i.test(sec) ||
          (country !== "" && country !== "india" && country !== "in"))
      );
    };
    const b2clLimitForDate = (postingDate?: string | null) =>
      (postingDate || "") < "2024-11-01" ? 250000 : 100000;

    const exportSales = postedSalesVchs.filter((v) => isExportSale(v));
    const b2bSales = postedSalesVchs.filter((v) => !isExportSale(v) && (v.party_gstin || "").trim().length === 15 && v.voucher_type === "SALES");
    // GSTR-1 Table 5 (B2CL) covers strictly INTER-STATE unregistered supplies > ₹1L (w.e.f. 01-Nov-2024) / > ₹2.5L (prior).
    const isB2cl = (v: Voucher) =>
      Number(v.igst_amount || 0) > 0 && Number(v.total_amount || 0) > b2clLimitForDate(v.posting_date);
    const b2clSales = postedSalesVchs.filter(
      (v) =>
        !isExportSale(v) &&
        (v.party_gstin || "").trim().length !== 15 &&
        v.voucher_type === "SALES" &&
        Number(v.gst_amount || 0) > 0 &&
        isB2cl(v)
    );
    const b2csSales = postedSalesVchs.filter(
      (v) =>
        !isExportSale(v) &&
        (v.party_gstin || "").trim().length !== 15 &&
        v.voucher_type === "SALES" &&
        Number(v.gst_amount || 0) > 0 &&
        !isB2cl(v)
    );
    const cdnrSales = postedSalesVchs.filter((v) => ["CREDIT_NOTE", "DEBIT_NOTE"].includes(v.voucher_type) && (v.party_gstin || "").trim().length === 15);
    const cdnurSales = postedSalesVchs.filter((v) => ["CREDIT_NOTE", "DEBIT_NOTE"].includes(v.voucher_type) && (v.party_gstin || "").trim().length !== 15);
    const nilSales = postedSalesVchs.filter((v) => !isExportSale(v) && Number(v.gst_amount || 0) === 0);
    const uncertainVchs = gstVchs.filter(
      (v) =>
        v.status === "POSTED" &&
        (v.gst_recon_status === "UNCERTAIN" ||
          (v.voucher_type === "SALES" &&
            !isExportSale(v) &&
            Number(v.gst_amount || 0) === 0 &&
            Number(v.taxable_amount || 0) > 0 &&
            !v.party_gstin))
    );

    // Transaction Value (taxable_amount) is paid to supplier/customer;
    // Statutory Taxable Base (assessable_value when overridden or Import BOE) governs GST paid to Government.
    const govTaxableBase = (v: Voucher) => {
      const ass = Number(v.assessable_value || 0);
      const tx = Number(v.taxable_amount || 0);
      return ass > 0 && (Boolean(v.is_import) || Boolean(v.bill_of_entry_no) || Math.abs(ass - tx) > 0.5) ? ass : tx;
    };
    const sumTax = (arr: Voucher[]) => ({
      count: arr.length,
      taxable: round2(arr.reduce((s, v) => s + govTaxableBase(v), 0)),
      igst: round2(arr.reduce((s, v) => s + Number(v.igst_amount || 0), 0)),
      cgst: round2(arr.reduce((s, v) => s + Number(v.cgst_amount || 0), 0)),
      sgst: round2(arr.reduce((s, v) => s + Number(v.sgst_amount || 0), 0)),
      cess: round2(arr.reduce((s, v) => s + Number(v.cess_amount || 0), 0)),
      tax: round2(arr.reduce((s, v) => s + Number(v.gst_amount || 0), 0)),
      total: round2(arr.reduce((s, v) => s + Number(v.total_amount || 0), 0)),
    });
    // Signed net outward supply per Sec 34 / GSTR-3B & GSTR-9: SALES + OUTWARD DEBIT_NOTE - CREDIT_NOTE
    const sumTaxSigned = (arr: Voucher[]) => {
      const signOf = (v: Voucher) => (v.voucher_type === "CREDIT_NOTE" ? -1 : 1);
      return {
        count: arr.length,
        taxable: round2(arr.reduce((s, v) => s + signOf(v) * govTaxableBase(v), 0)),
        igst: round2(arr.reduce((s, v) => s + signOf(v) * Number(v.igst_amount || 0), 0)),
        cgst: round2(arr.reduce((s, v) => s + signOf(v) * Number(v.cgst_amount || 0), 0)),
        sgst: round2(arr.reduce((s, v) => s + signOf(v) * Number(v.sgst_amount || 0), 0)),
        cess: round2(arr.reduce((s, v) => s + signOf(v) * Number(v.cess_amount || 0), 0)),
        tax: round2(arr.reduce((s, v) => s + signOf(v) * Number(v.gst_amount || 0), 0)),
        total: round2(arr.reduce((s, v) => s + signOf(v) * Number(v.total_amount || 0), 0)),
      };
    };
    const subtractTax = (base: ReturnType<typeof sumTax>, minusArr: Voucher[]) => {
      const minus = sumTax(minusArr);
      return {
        count: base.count,
        taxable: round2(Math.max(0, base.taxable - minus.taxable)),
        igst: round2(Math.max(0, base.igst - minus.igst)),
        cgst: round2(Math.max(0, base.cgst - minus.cgst)),
        sgst: round2(Math.max(0, base.sgst - minus.sgst)),
        cess: round2(Math.max(0, base.cess - minus.cess)),
        tax: round2(Math.max(0, base.tax - minus.tax)),
        total: round2(Math.max(0, base.total - minus.total)),
      };
    };

    // Build HSN/SAC Table 12 summary (B2B vs B2C + Outward vs Inward)
    const buildHsnTable = (targetVchs: Voucher[]) => {
      const map = new Map<string, { hsn: string; description: string; uqc: string; qty: number; taxRate: number; taxable: number; igst: number; cgst: number; sgst: number; cess: number; tax: number; total: number }>();
      for (const v of targetVchs) {
        if (v.status !== "POSTED") continue;
        const lines = ds.invLinesByVoucher.get(v.id) ?? [];
        const lineGovTx = (ln: (typeof lines)[number]) => {
          const lTx = Math.abs(Number(ln.taxable_amount || 0));
          const lAss = Math.abs(Number(ln.assessable_value || 0));
          return lAss > 0 && (Boolean(v.is_import) || Boolean(v.bill_of_entry_no) || Math.abs(lAss - lTx) > 0.5)
            ? lAss
            : lTx;
        };
        const vTaxable = govTaxableBase(v);
        const rateWeightTotal = lines.reduce(
          (s, ln) => s + (lineGovTx(ln) * Number(ln.gst_rate || 0)) / 100,
          0
        );
        for (const l of lines) {
          const hsn = (l.hsn_code || "UNSPECIFIED").trim();
          const uqc = uqcForUnit(l.unit_code || "PCS", ds.uqcBySymbol);
          const rate = Number(l.gst_rate || 0);
          const key = `${hsn}::${uqc}::${rate}`;
          const tx = lineGovTx(l);
          const ratio =
            rateWeightTotal > 0
              ? ((tx * rate) / 100) / rateWeightTotal
              : vTaxable > 0
                ? tx / vTaxable
                : 0;
          const row = map.get(key) ?? { hsn, description: l.item_name.slice(0, 60), uqc, qty: 0, taxRate: rate, taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, tax: 0, total: 0 };
          row.qty = round2(row.qty + Number(l.qty || 0));
          row.taxable = round2(row.taxable + tx);
          row.igst = round2(row.igst + Number(v.igst_amount || 0) * ratio);
          row.cgst = round2(row.cgst + Number(v.cgst_amount || 0) * ratio);
          row.sgst = round2(row.sgst + Number(v.sgst_amount || 0) * ratio);
          row.cess = round2(row.cess + Number(v.cess_amount || 0) * ratio);
          row.tax = round2(row.igst + row.cgst + row.sgst + row.cess);
          row.total = round2(row.taxable + row.tax);
          map.set(key, row);
        }
      }
      return Array.from(map.values()).sort((a, b) => a.hsn.localeCompare(b.hsn));
    };

    const gstr1Tables = [
      { key: "B2B", label: "B2B Invoices - 4A, 4B, 4C, 6B, 6C", ...sumTax(b2bSales) },
      { key: "B2CL", label: "B2C (Large) Invoices - 5A, 5B", ...sumTax(b2clSales) },
      { key: "EXPORTS", label: "Exports Invoices - 6A", ...sumTax(exportSales) },
      { key: "CDNR", label: "Credit or Debit Notes (Registered) - 9B", ...sumTax(cdnrSales) },
      { key: "CDNUR", label: "Credit or Debit Notes (Unregistered) - 9B", ...sumTax(cdnurSales) },
      { key: "B2CS", label: "B2C (Small) Invoices - 7", ...sumTax(b2csSales) },
      { key: "NIL", label: "Nil Rated Invoices - 8A, 8B, 8C, 8D", ...sumTax(nilSales) },
    ];

    const rcmVchs = purchVchs.filter((v) => v.is_rcm);
    const importGoods = purchVchs.filter((v) => v.is_import);
    const otherItc = purchVchs.filter((v) => !v.is_import && !v.is_rcm && v.is_eligible_for_itc);
    const reversedItc = purchVchs.filter((v) => !v.is_eligible_for_itc);
    const eligible4aVchs = Array.from(
      new Set([...importGoods, ...rcmVchs, ...otherItc].filter((v) => v.is_eligible_for_itc !== false))
    );

    const ewbMissing = postedSalesVchs.filter(
      (v) => v.voucher_type === "SALES" && Number(v.total_amount || 0) > 50000 && !v.eway_bill_no
    );
    const ewbWithoutPartB = postedSalesVchs.filter(
      (v) => Boolean(v.eway_bill_no) && !v.eway_part_b_updated && !v.vehicle_no
    );

    // Annual Computation Monthly Outward (Net: Sales + Outward Debit Notes - Credit Notes) / Inward (Net of Inward Purchase Return Debit Notes)
    const monthlyOutward = INDIAN_FY_MONTHS.map((m) => {
      const mv = ds.vouchers.filter(
        (v) =>
          isOutwardSupplyVch(v) &&
          v.status === "POSTED" &&
          monthNumFromIso(v.posting_date) === m.idx
      );
      return { month: m.label, short: m.short, ...sumTaxSigned(mv) };
    });
    const monthlyInward = INDIAN_FY_MONTHS.map((m) => {
      const mv = ds.vouchers.filter((v) => isGstInward(v) && monthNumFromIso(v.posting_date) === m.idx);
      const mdn = ds.vouchers.filter((v) => isInwardDebitNote(v) && monthNumFromIso(v.posting_date) === m.idx);
      return { month: m.label, short: m.short, ...subtractTax(sumTax(mv), mdn) };
    });

    // Recon summary using real gst_portal_records
    const portalB2b = ds.portalRows;
    const reconSummary = {
      gstr1: {
        reconciled: b2bSales.filter((v) => v.gst_recon_status === "RECONCILED").length,
        booksOnly: b2bSales.filter((v) => v.gst_recon_status !== "RECONCILED").length,
        portalOnly: portalB2b.filter((p) => p.return_type === "GSTR1" && !p.matched_voucher_id).length,
        uncertain: uncertainVchs.length,
        rows: sumTax(b2bSales),
      },
      gstr2a: {
        reconciled: purchVchs.filter((v) => v.gst_recon_status === "RECONCILED").length,
        booksOnly: purchVchs.filter((v) => v.gst_recon_status !== "RECONCILED").length,
        portalOnly: portalB2b.filter((p) => p.return_type === "GSTR2A" && !p.matched_voucher_id).length,
        uncertain: uncertainVchs.length,
        rows: sumTax(purchVchs),
      },
      gstr2b: {
        reconciled: purchVchs.filter((v) => v.gst_recon_status === "RECONCILED").length,
        booksOnly: purchVchs.filter((v) => v.gst_recon_status !== "RECONCILED").length,
        portalOnly: portalB2b.filter((p) => p.return_type === "GSTR2B" && !p.matched_voucher_id).length,
        uncertain: uncertainVchs.length,
        rows: sumTax(otherItc),
      },
    };

    const gstChallans = ds.banks
      .filter((b) => {
        const v = vchMap.get(b.voucher_id);
        return v && v.status === "POSTED" && (v.voucher_type === "PAYMENT" || /gst|challan|pmt/i.test(`${v.narration} ${b.utr_ref} ${b.payment_favouring}`));
      })
      .map((b) => {
        const v = vchMap.get(b.voucher_id)!;
        const acc = b.bank_account_id ? ds.accountById.get(b.bank_account_id) : undefined;
        return {
          bankAllocId: b.id,
          voucherId: v.id,
          date: v.posting_date,
          particulars: v.party_name || b.payment_favouring || "GST Payment",
          voucherType: v.voucher_type,
          voucherNo: v.voucher_number,
          taxPaymentType: "GST Challan",
          periodFrom: v.gst_portal_period || monthKeyFromIso(v.posting_date),
          periodTo: v.gst_portal_period || monthKeyFromIso(v.posting_date),
          modeOfPayment: b.transaction_type,
          bankName: acc?.bank_name || acc?.name || "",
          cpin: b.cpin || "",
          cin: b.cin || "",
          brnUtr: b.utr_ref || "",
          instrumentNo: b.instrument_no || "",
          instrumentDate: b.instrument_date || "",
          paymentDate: b.bankers_date || v.posting_date,
          amount: Number(b.amount || v.total_amount || 0),
        };
      });

    const validateParties = ds.parties.map((p, idx) => {
      const g = (p.gstin || "").trim().toUpperCase();
      const validFormat = !g || verifyGstinChecksum(g);
      return {
        slNo: idx + 1,
        partyId: p.id,
        name: p.name,
        address: p.address || "",
        state: p.state || "",
        country: p.country_of_residence || "India",
        registrationType: p.gst_registration_type || (g ? "Regular" : "Unregistered"),
        gstin: g,
        pan: resolvePanFromInputs(p.pan, g),
        isValidFormat: validFormat,
        isException: Boolean((p.gst_registration_type === "Regular" && !g) || !validFormat),
      };
    });

    return {
      meta,
      gstr1: {
        totalVouchers: gstVchs.length,
        includedCount: b2bSales.length + b2clSales.length + exportSales.length + b2csSales.length + cdnrSales.length + cdnurSales.length,
        readyForUpload: b2bSales.filter((v) => v.gst_filing_status !== "FILED").length,
        notRelevant: gstVchs.length - salesVchs.length,
        uncertainCount: uncertainVchs.length,
        uncertainVouchers: uncertainVchs.slice(0, 200).map((v) => ({ ...enrichVoucherRow(v, ds), sectionKey: "UNCERTAIN" })),
        tables: gstr1Tables,
        hsnB2b: buildHsnTable([...b2bSales, ...exportSales]),
        hsnB2c: buildHsnTable([...b2clSales, ...b2csSales]),
        docSummary: {
          issued: salesVchs.filter((v) => v.status === "POSTED" || v.status === "CANCELLED").length,
          cancelled: salesVchs.filter((v) => v.status === "CANCELLED").length,
          netIssued: salesVchs.filter((v) => v.status === "POSTED").length,
        },
        partyDrilldown: b2bSales.slice(0, 300).map((v) => ({ ...enrichVoucherRow(v, ds), sectionKey: "B2B" })),
        allVouchers: [
          ...b2bSales.map((v) => ({ ...enrichVoucherRow(v, ds), sectionKey: "B2B" })),
          ...b2clSales.map((v) => ({ ...enrichVoucherRow(v, ds), sectionKey: "B2CL" })),
          ...exportSales.map((v) => ({ ...enrichVoucherRow(v, ds), sectionKey: "EXPORTS" })),
          ...cdnrSales.map((v) => ({ ...enrichVoucherRow(v, ds), sectionKey: "CDNR" })),
          ...cdnurSales.map((v) => ({ ...enrichVoucherRow(v, ds), sectionKey: "CDNUR" })),
          ...b2csSales.map((v) => ({ ...enrichVoucherRow(v, ds), sectionKey: "B2CS" })),
        ].slice(0, 1000),
        nilVouchers: nilSales.slice(0, 300).map((v) => ({ ...enrichVoucherRow(v, ds), sectionKey: "NIL" })),
      },
      gstr3b: {
        totalVouchers: gstVchs.length,
        includedCount: postedSalesVchs.length + purchVchs.length,
        notRelevant: Math.max(0, gstVchs.length - postedSalesVchs.length - purchVchs.length),
        uncertainCount: uncertainVchs.length,
        t31a: sumTaxSigned(postedSalesVchs.filter((v) => !isExportSale(v) && Number(v.gst_amount || 0) > 0)),
        t31b: sumTaxSigned(exportSales),
        t31c: sumTaxSigned(postedSalesVchs.filter((v) => !isExportSale(v) && Number(v.gst_amount || 0) === 0)),
        t31d: sumTax(rcmVchs),
        // GSTR-3B Table 3.2 covers strictly INTER-STATE taxable supplies made to unregistered persons (IGST > 0)
        t32Unreg: sumTaxSigned(
          [...b2clSales, ...b2csSales, ...cdnurSales].filter((v) => Number(v.igst_amount || 0) > 0)
        ),
        t4a1ImportGoods: sumTax(importGoods.filter((v) => v.is_eligible_for_itc !== false)),
        t4a3Rcm: sumTax(rcmVchs.filter((v) => v.is_eligible_for_itc !== false)),
        t4a5OtherItc: sumTax(otherItc),
        t4bReversed: sumTax(reversedItc),
        t4cNetItc: subtractTax(sumTax(eligible4aVchs), inwardDebitNoteVchs),
        totalLiability: sumTaxSigned([...postedSalesVchs, ...rcmVchs]),
        creditNotesSubtracted: sumTax(postedSalesVchs.filter((v) => v.voucher_type === "CREDIT_NOTE")),
        debitNotesAdded: sumTax(postedSalesVchs.filter((v) => v.voucher_type === "DEBIT_NOTE")),
        inwardDebitNotesReduced: sumTax(inwardDebitNoteVchs),
      },
      annualComputation: {
        totalLiability: sumTaxSigned(
          ds.vouchers.filter((v) => isOutwardSupplyVch(v) && v.status === "POSTED")
        ),
        totalItc: subtractTax(
          sumTax(ds.vouchers.filter((v) => isGstInward(v) && v.is_eligible_for_itc !== false)),
          ds.vouchers.filter(isInwardDebitNote)
        ),
        monthlyOutward,
        monthlyInward,
        hsnOutward: buildHsnTable(ds.vouchers.filter((v) => v.voucher_type === "SALES" || (v.voucher_type === "DEBIT_NOTE" && !isCommercialNote(v) && classifyDebitNoteDirection(v) === "OUTWARD"))),
        hsnInward: buildHsnTable(ds.vouchers.filter((v) => isGstInward(v))),
      },
      ewayBill: {
        missingInfo: ewbMissing.map((v) => enrichVoucherRow(v, ds)),
        withoutPartB: ewbWithoutPartB.map((v) => enrichVoucherRow(v, ds)),
        generatedCount: postedSalesVchs.filter((v) => Boolean(v.eway_bill_no)).length,
      },
      reconciliation: reconSummary,
      challans: gstChallans,
      ims: {
        total: ds.portalRows.filter((p) => p.return_type === "IMS" || p.return_type === "GSTR2B").length,
        pending: ds.portalRows.filter((p) => p.ims_action === "PENDING").length,
        accepted: ds.portalRows.filter((p) => p.ims_action === "ACCEPT").length,
        rejected: ds.portalRows.filter((p) => p.ims_action === "REJECT").length,
        records: ds.portalRows.slice(0, 100),
      },
      reverseCharge: (() => {
        const totalLiability = round2(rcmVchs.reduce((s, v) => s + Number(v.gst_amount || 0), 0));
        const booked = round2(rcmVchs.filter((v) => v.status === "POSTED").reduce((s, v) => s + Number(v.gst_amount || 0), 0));
        return {
          totalLiability,
          booked,
          balanceToBook: round2(Math.max(0, totalLiability - booked)),
        };
      })(),
      utilities: (() => {
        const fyNow = new Date(Date.now() + 5.5 * 3600 * 1000);
        const defFyStart = `${fyNow.getUTCMonth() >= 3 ? fyNow.getUTCFullYear() : fyNow.getUTCFullYear() - 1}-04-01`;
        return {
          gstRateSetupItems: ds.items.map((i) => ({ id: i.id, kind: "STOCK_ITEM", name: i.name, taxability: Number(i.gst_rate || 0) > 0 ? "Taxable" : "Exempt", gstRate: Number(i.gst_rate || 0), hsnSac: i.hsn_code || "", effectiveFrom: i.effective_from || defFyStart })),
          gstRateSetupLedgers: ds.accounts.map((a) => ({ id: a.id, kind: "LEDGER", name: a.name, taxability: a.gst_applicable ? "Taxable" : "Not Applicable", gstRate: Number(a.gst_rate || 0), hsnSac: a.hsn_sac_code || "", effectiveFrom: a.effective_from || defFyStart })),
          units: ds.unitRows.map((u) => ({ id: u.id, symbol: u.symbol, formalName: u.formal_name || u.symbol, uqcCode: u.uqc_code || "" })),
          validateParties,
        };
      })(),
    };
  }

  if (mode === "msme_suite") {
    const panMap = new Map<string, {
      pan: string;
      partyName: string;
      udyamRegNo: string;
      enterpriseType: string;
      activityType: string;
      sec43bhApplicable: boolean;
      sec43bhDisallowedAmt: number;
      complianceStatus:
        | "DISALLOWED_43BH"
        | "AT_RISK"
        | "EXEMPT_TRADER"
        | "EXEMPT_MEDIUM_NON_MSME"
        | "COMPLIANT"
        | "NEEDS_UDYAM_CHECK";
      paidWithinCount: number; paidWithinAmt: number;
      paidAfterCount: number; paidAfterAmt: number;
      outWithinCount: number; outWithinAmt: number;
      outAfterCount: number; outAfterAmt: number;
    }>();

    const pBills = ds.vouchers.filter((v) => v.voucher_type === "PURCHASE" && v.status === "POSTED");
    for (const v of pBills) {
      const pty =
        ds.partyByKey.get(`${v.entity_id}::${(v.party_name || "").trim().toLowerCase()}`) ??
        ds.partyByKey.get(`ANY::${(v.party_name || "").trim().toLowerCase()}`);
      const pan = resolvePanFromInputs(pty?.pan, v.party_gstin || pty?.gstin);
      const key = pan || (v.party_name || "Vendor").toUpperCase();
      const row = panMap.get(key) ?? {
        pan,
        partyName: pty?.name || v.party_name || "Vendor",
        udyamRegNo: pty?.udyam_reg_no || "",
        enterpriseType: pty?.msme_enterprise_type || "Unknown",
        activityType: pty?.msme_activity_type || "",
        sec43bhApplicable: false,
        sec43bhDisallowedAmt: 0,
        complianceStatus: "NEEDS_UDYAM_CHECK" as const,
        paidWithinCount: 0, paidWithinAmt: 0,
        paidAfterCount: 0, paidAfterAmt: 0,
        outWithinCount: 0, outWithinAmt: 0,
        outAfterCount: 0, outAfterAmt: 0,
      };
      const total = Number(v.total_amount || 0);
      const paid = Number(v.paid_amount || 0);
      const pending = Math.max(0, total - paid);
      const age = daysBetween(v.supplier_invoice_date || v.posting_date, ds.asOfDate);
      if (pending < 0.01) {
        if (age <= 45) { row.paidWithinCount += 1; row.paidWithinAmt = round2(row.paidWithinAmt + total); }
        else { row.paidAfterCount += 1; row.paidAfterAmt = round2(row.paidAfterAmt + total); }
      } else {
        if (age <= 45) { row.outWithinCount += 1; row.outWithinAmt = round2(row.outWithinAmt + pending); }
        else { row.outAfterCount += 1; row.outAfterAmt = round2(row.outAfterAmt + pending); }
      }
      panMap.set(key, row);
    }

    const annexureRows = Array.from(panMap.values())
      .map((r) => {
        const isMicroSmall = r.enterpriseType === "Micro" || r.enterpriseType === "Small";
        const isTrader = /^trad/i.test(r.activityType.trim());
        const sec43bhApplicable = isMicroSmall && !isTrader;
        const sec43bhDisallowedAmt = sec43bhApplicable ? r.outAfterAmt : 0;
        let complianceStatus: typeof r.complianceStatus = "COMPLIANT";
        if (r.enterpriseType === "Unknown" || (!r.udyamRegNo.trim() && r.enterpriseType !== "Non-MSME")) {
          complianceStatus = "NEEDS_UDYAM_CHECK";
        } else if (isMicroSmall && isTrader) {
          complianceStatus = "EXEMPT_TRADER";
        } else if (r.enterpriseType === "Medium" || r.enterpriseType === "Non-MSME") {
          complianceStatus = "EXEMPT_MEDIUM_NON_MSME";
        } else if (sec43bhApplicable && r.outAfterAmt > 0.01) {
          complianceStatus = "DISALLOWED_43BH";
        } else if (sec43bhApplicable && (r.paidAfterAmt > 0.01 || r.outWithinAmt > 0.01)) {
          complianceStatus = "AT_RISK";
        }
        return {
          ...r,
          sec43bhApplicable,
          sec43bhDisallowedAmt,
          complianceStatus,
        };
      })
      .sort(
        (a, b) =>
          b.sec43bhDisallowedAmt - a.sec43bhDisallowedAmt ||
          b.outAfterAmt - a.outAfterAmt ||
          a.partyName.localeCompare(b.partyName)
      );

    const summary = {
      totalVendors: annexureRows.length,
      microSmallCount: annexureRows.filter((r) => r.enterpriseType === "Micro" || r.enterpriseType === "Small").length,
      mediumCount: annexureRows.filter((r) => r.enterpriseType === "Medium").length,
      nonMsmeCount: annexureRows.filter((r) => r.enterpriseType === "Non-MSME").length,
      tradersExemptCount: annexureRows.filter((r) => r.complianceStatus === "EXEMPT_TRADER").length,
      unverifiedUnknownCount: annexureRows.filter((r) => r.complianceStatus === "NEEDS_UDYAM_CHECK").length,
      totalOutstandingOver45Amt: round2(annexureRows.reduce((s, r) => s + r.outAfterAmt, 0)),
      sec43bhDisallowedAmt: round2(annexureRows.reduce((s, r) => s + r.sec43bhDisallowedAmt, 0)),
      paidAfter45Amt: round2(annexureRows.reduce((s, r) => s + r.paidAfterAmt, 0)),
    };

    return {
      meta,
      allowedCreditDays: 45,
      summary,
      annexureRows,
      partyMsmeDetails: ds.parties.map((p, idx) => ({
        slNo: idx + 1,
        partyId: p.id,
        entityId: p.entity_id || "",
        name: p.name,
        maintainBillByBill: Boolean(p.maintain_bill_by_bill ?? true),
        defaultCreditPeriod: Number(p.payment_terms_days || 30),
        state: p.state || "",
        country: p.country_of_residence || "India",
        enterpriseType: p.msme_enterprise_type || "Unknown",
        udyamRegNo: p.udyam_reg_no || "",
        activityType: p.msme_activity_type || "",
      })),
    };
  }

  if (mode === "exceptions") {
    const todayIso = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    const optionalVouchers = ds.vouchers.filter((v) => v.status === "OPTIONAL").map((v) => enrichVoucherRow(v, ds));
    const cancelledVouchers = ds.vouchers.filter((v) => v.status === "CANCELLED").map((v) => enrichVoucherRow(v, ds));
    const postDatedVouchers = ds.vouchers
      .filter((v) => v.status !== "CANCELLED" && v.posting_date > todayIso)
      .map((v) => enrichVoucherRow(v, ds));
    const negativeLedgers = ds.accounts
      .map((a) => {
        const bal = getSignedBalance(a, drByAcc.get(a.id) ?? 0, crByAcc.get(a.id) ?? 0);
        const unexpected = (a.account_group === "ASSET" && bal < -0.01) || (a.account_group === "LIABILITY" && bal > 0.01);
        return unexpected ? { accountId: a.id, name: a.name, groupName: groupLabelOfAccount(a), balance: bal } : null;
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));
    const negativeStock = ds.items
      .filter((i) => Number(i.qty_on_hand || 0) < 0)
      .map((i) => ({ itemId: i.id, name: i.name, hsnCode: i.hsn_code, qty: Number(i.qty_on_hand || 0), unit: i.unit }));
    const overdueReceivables = postedVouchers
      .filter((v) => v.voucher_type === "SALES" && Number(v.total_amount || 0) - Number(v.paid_amount || 0) > 0.01 && (v.due_date || v.posting_date) < ds.asOfDate)
      .map((v) => enrichVoucherRow(v, ds));
    const overduePayables = postedVouchers
      .filter((v) => ["PURCHASE", "EXPENSE"].includes(v.voucher_type) && Number(v.total_amount || 0) - Number(v.paid_amount || 0) > 0.01 && (v.due_date || v.posting_date) < ds.asOfDate)
      .map((v) => enrichVoucherRow(v, ds));

    return {
      meta,
      counts: {
        optional: optionalVouchers.length,
        cancelled: cancelledVouchers.length,
        postDated: postDatedVouchers.length,
        negativeLedgers: negativeLedgers.length,
        negativeStock: negativeStock.length,
        overdueReceivables: overdueReceivables.length,
        overduePayables: overduePayables.length,
      },
      optionalVouchers,
      cancelledVouchers,
      postDatedVouchers,
      negativeLedgers,
      negativeStock,
      overdueReceivables,
      overduePayables,
    };
  }

  if (mode === "data_analysis") {
    const squaredOff = ds.accounts.filter((a) => {
      const dr = drByAcc.get(a.id) ?? 0;
      const cr = crByAcc.get(a.id) ?? 0;
      const cl = getSignedBalance(a, dr, cr);
      return (dr > 0 || cr > 0) && Math.abs(cl) < 0.01;
    }).map((a) => ({ id: a.id, name: a.name, groupName: groupLabelOfAccount(a), dr: round2(drByAcc.get(a.id) ?? 0), cr: round2(crByAcc.get(a.id) ?? 0), closing: 0 }));

    const notUsed = ds.accounts.filter((a) => (txnCountByAcc.get(a.id) ?? 0) === 0 && getEffectiveOpening(a) === 0)
      .map((a) => ({ id: a.id, name: a.name, groupName: groupLabelOfAccount(a) }));

    const usedOnlyCurrent = ds.accounts.filter((a) => (txnCountByAcc.get(a.id) ?? 0) > 0 && getEffectiveOpening(a) === 0)
      .map((a) => ({ id: a.id, name: a.name, groupName: groupLabelOfAccount(a), closing: getSignedBalance(a, drByAcc.get(a.id) ?? 0, crByAcc.get(a.id) ?? 0) }));

    // Repeated transactions: same party + exact amount
    const dupMap = new Map<string, Voucher[]>();
    for (const v of postedVouchers) {
      if (!v.party_name || Number(v.total_amount || 0) <= 0) continue;
      const key = `${v.entity_id}::${v.voucher_type}::${v.party_name.trim().toLowerCase()}::${round2(Number(v.total_amount))}`;
      const list = dupMap.get(key) ?? [];
      list.push(v);
      dupMap.set(key, list);
    }
    const repeated = Array.from(dupMap.values())
      .filter((arr) => arr.length >= 2)
      .slice(0, 50)
      .map((arr) => ({ party: arr[0].party_name, type: arr[0].voucher_type, amount: Number(arr[0].total_amount), count: arr.length, dates: arr.map((x) => x.posting_date) }));

    // RSF (Relative Size Factor) = Max Txn / 2nd Max Txn per party per entity
    const partyAmts = new Map<string, { party: string; amts: number[] }>();
    for (const v of postedVouchers) {
      if (!v.party_name || Number(v.total_amount || 0) <= 0) continue;
      const pk = `${v.entity_id}::${v.party_name.trim().toLowerCase()}`;
      const bucket = partyAmts.get(pk) ?? { party: v.party_name, amts: [] };
      bucket.amts.push(Number(v.total_amount));
      partyAmts.set(pk, bucket);
    }
    const rsfRows = Array.from(partyAmts.values())
      .map(({ party, amts }) => {
        const sorted = [...amts].sort((a, b) => b - a);
        const max1 = sorted[0] ?? 0;
        const max2 = sorted[1] ?? 0;
        const rsf = max2 > 0 ? round2(max1 / max2) : 0;
        return { party, txnCount: amts.length, maxTxn: round2(max1), secondMax: round2(max2), rsf };
      })
      .filter((x) => x.txnCount >= 2 && x.rsf >= 2)
      .sort((a, b) => b.rsf - a.rsf)
      .slice(0, 30);

    const holidays = postedVouchers
      .map((v) => ({ v, h: isSundayOrHoliday(v.posting_date) }))
      .filter((x) => x.h.hit)
      .slice(0, 100)
      .map((x) => ({ voucherId: x.v.id, date: x.v.posting_date, reason: x.h.reason, voucherNo: x.v.voucher_number, type: x.v.voucher_type, party: x.v.party_name, amount: Number(x.v.total_amount || 0) }));

    const cashContra = postedVouchers
      .filter(
        (v) =>
          v.voucher_type === "CONTRA" ||
          (v.voucher_type === "PAYMENT" &&
            Number(v.total_amount || 0) > 10000 &&
            /\bcash\b/i.test(v.narration || "") &&
            !/\b(?:neft|rtgs|imps|upi|online|card|cash\s+discount)\b/i.test(v.narration || ""))
      )
      .slice(0, 60)
      .map((v) => ({ voucherId: v.id, date: v.posting_date, voucherNo: v.voucher_number, type: v.voucher_type, amount: Number(v.total_amount || 0), narration: v.narration }));

    const byValDesc = [...postedVouchers].filter((v) => Number(v.total_amount || 0) > 0).sort((a, b) => Number(b.total_amount) - Number(a.total_amount));
    const highest = byValDesc.slice(0, 15).map((v) => enrichVoucherRow(v, ds));
    const lowest = byValDesc.slice(-15).reverse().map((v) => enrichVoucherRow(v, ds));
    const pendingDocs = postedVouchers.filter((v) => (v.voucher_type === "PURCHASE" && !v.supplier_invoice_no) || (v.voucher_type === "SALES" && Number(v.total_amount || 0) > 50000 && !v.eway_bill_no)).slice(0, 100).map((v) => enrichVoucherRow(v, ds));
    const pendingAdvances = ds.bills.filter((b) => {
      const v = b.voucher_id ? vchMap.get(b.voucher_id) : undefined;
      return (!v || v.status === "POSTED") && (b.bill_type === "Advance" || b.bill_type === "On Account");
    }).slice(0, 80);
    const staleCheques = ds.banks.filter((b) => {
      const v = vchMap.get(b.voucher_id);
      return (!v || v.status === "POSTED") && b.brs_status === "Pending" && daysBetween(b.instrument_date || ds.asOfDate, ds.asOfDate) > 90;
    }).slice(0, 80);

    return {
      meta,
      procedures: [
        { key: "coa_verification", title: "Verification of Chart of Accounts", count: squaredOff.length + notUsed.length + usedOnlyCurrent.length, squaredOff, notUsed, usedOnlyCurrent },
        { key: "stock_verification", title: "Verification of Stock Items", count: ds.items.filter((i) => Number(i.qty_on_hand || 0) < 0 || Number(i.gst_rate || 0) === 0).length, rows: ds.items.filter((i) => Number(i.qty_on_hand || 0) < 0 || Number(i.gst_rate || 0) === 0).map((i) => ({ name: i.name, qty: Number(i.qty_on_hand || 0), gstRate: Number(i.gst_rate || 0), hsn: i.hsn_code })) },
        { key: "balances_verification", title: "Verification of Balances", count: ds.accounts.filter((a) => (a.account_group === "ASSET" && getSignedBalance(a, drByAcc.get(a.id) ?? 0, crByAcc.get(a.id) ?? 0) < 0) || (a.account_group === "LIABILITY" && getSignedBalance(a, drByAcc.get(a.id) ?? 0, crByAcc.get(a.id) ?? 0) > 0)).length },
        { key: "analytical_procedures", title: "Analytical Procedures", count: ds.accounts.filter((a) => ["REVENUE", "EXPENSE"].includes(a.account_group)).length },
        { key: "pending_documents", title: "Pending Documents", count: pendingDocs.length, rows: pendingDocs },
        { key: "periodic_payments", title: "Periodic Payments and Receipts", count: repeated.filter((r) => r.type === "PAYMENT" || r.type === "RECEIPT").length, rows: repeated.filter((r) => r.type === "PAYMENT" || r.type === "RECEIPT") },
        { key: "repeated_transactions", title: "Repeated Transactions", count: repeated.length, rows: repeated },
        { key: "rsf", title: "Relative Size Factor (RSF)", count: rsfRows.length, rows: rsfRows },
        { key: "inter_bank", title: "Inter Bank Transactions", count: postedVouchers.filter((v) => v.voucher_type === "CONTRA").length, rows: cashContra },
        { key: "cash_withdrawals", title: "Cash Withdrawals / Deposits to Bank", count: cashContra.length, rows: cashContra },
        { key: "fixed_assets", title: "Fixed Assets Analysis", count: ds.accounts.filter((a) => /fixed|plant|machinery|furniture|vehicle/i.test(`${a.sub_group} ${a.name}`)).length },
        { key: "holidays", title: "Transactions on Holiday", count: holidays.length, rows: holidays },
        { key: "high_low", title: "Highest and Lowest Value Transactions", count: highest.length + lowest.length, highest, lowest },
        { key: "pending_advances", title: "Pending Advances", count: pendingAdvances.length, rows: pendingAdvances },
        { key: "stale_cheques", title: "Stale Cheques / Instruments", count: staleCheques.length, rows: staleCheques },
      ],
    };
  }

  if (mode === "voucher_verification") {
    const vTypeFilter = (opts.voucherType || "ALL").toUpperCase();
    const rows = ds.vouchers.filter((v) => vTypeFilter === "ALL" || v.voucher_type === vTypeFilter);
    const total = rows.length;
    const sampled = rows.filter((v) => v.is_manually_sampled).length;
    const verified = rows.filter((v) => v.audit_status === "VERIFIED").length;
    const intPending = rows.filter((v) => v.audit_status === "INTERNAL_OBS_PENDING").length;
    const intClarified = rows.filter((v) => v.audit_status === "INTERNAL_OBS_CLARIFIED").length;
    const extPending = rows.filter((v) => v.audit_status === "EXTERNAL_CLAR_PENDING").length;
    const extClarified = rows.filter((v) => v.audit_status === "EXTERNAL_CLAR_CLARIFIED").length;
    const altered = rows.filter((v) => Boolean(v.altered_on) && v.audit_status !== "VERIFIED").length;

    const byTypeMap = new Map<string, { voucherType: string; total: number; verified: number; sampled: number }>();
    for (const v of ds.vouchers) {
      const e = byTypeMap.get(v.voucher_type) ?? { voucherType: v.voucher_type, total: 0, verified: 0, sampled: 0 };
      e.total += 1;
      if (v.audit_status === "VERIFIED") e.verified += 1;
      if (v.is_manually_sampled) e.sampled += 1;
      byTypeMap.set(v.voucher_type, e);
    }

    const monthlySampling = INDIAN_FY_MONTHS.map((m) => {
      const mv = rows.filter((v) => monthNumFromIso(v.posting_date) === m.idx);
      return {
        month: m.label,
        total: mv.length,
        verified: mv.filter((v) => v.audit_status === "VERIFIED").length,
        sampled: mv.filter((v) => v.is_manually_sampled).length,
      };
    });

    return {
      meta,
      summary: {
        total,
        sampled,
        sampledPct: total > 0 ? round2((sampled / total) * 100) : 0,
        verified,
        intPending,
        intClarified,
        extPending,
        extClarified,
        altered,
      },
      byType: Array.from(byTypeMap.values()).sort((a, b) => a.voucherType.localeCompare(b.voucherType)),
      monthlySampling,
      vouchers: rows.slice(0, 200).map((v) => enrichVoucherRow(v, ds)),
    };
  }

  return { meta, error: `Unknown report mode: ${mode}` };
}

export async function duplicateVoucherById(tenantId: string, voucherId: string, createdBy: string) {
  await ensureErpSchemaReady();
  return await db.transaction(async (tx) => {
    const [orig] = await tx
      .select()
      .from(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId)))
      .limit(1);
    if (!orig) return null;

    const { id: _id, created_at: _c, ...rest } = orig;
    void _id;
    void _c;
    const newNumber = `${orig.voucher_number}-DUP-${Date.now().toString().slice(-4)}`;
    const [created] = await tx
      .insert(vouchers)
      .values({
        ...rest,
        voucher_number: newNumber,
        status: "DRAFT",
        created_by: createdBy,
        tally_guid: "",
        tally_remote_id: "",
        irn_no: "",
        irn_ack_no: "",
        irn_ack_date: "",
        irn_status: "",
        irn_signed_qr: "",
        eway_bill_no: "",
        eway_date: "",
        eway_part_b_updated: false,
        eway_valid_until: "",
        eway_qr_payload: "",
        gst_arn_no: "",
        gst_filing_status: "NOT_FILED",
        gst_recon_status: "PENDING",
        public_share_id: "",
        paid_amount: "0",
        payment_status: "OPEN",
        audit_status: "NOT_VERIFIED",
        audit_note: `Duplicated from ${orig.voucher_number}`,
      })
      .returning();

    const jls = await tx.select().from(journalLines).where(eq(journalLines.voucher_id, orig.id));
    if (jls.length > 0) {
      await tx.insert(journalLines).values(
        jls.map(({ id: _jid, ...jlRest }) => {
          void _jid;
          return { ...jlRest, voucher_id: created.id };
        })
      );
    }

    const ils = await tx.select().from(voucherInventoryLines).where(eq(voucherInventoryLines.voucher_id, orig.id));
    if (ils.length > 0) {
      await tx.insert(voucherInventoryLines).values(
        ils.map(({ id: _iid, created_at: _ic, ...ilRest }) => {
          void _iid;
          void _ic;
          return { ...ilRest, voucher_id: created.id };
        })
      );
    }

    return created;
  });
}

export async function bulkUpdatePartyMsme(
  tenantId: string,
  updates: Array<{
    partyId: string;
    enterpriseType: string;
    udyamRegNo: string;
    activityType: string;
    defaultCreditPeriod: number;
    maintainBillByBill: boolean;
  }>
) {
  await ensureErpSchemaReady();
  let updated = 0;
  await db.transaction(async (tx) => {
    for (const u of updates) {
      const res = await tx
        .update(partyProfiles)
        .set({
          msme_enterprise_type: u.enterpriseType,
          udyam_reg_no: u.udyamRegNo.trim().toUpperCase(),
          msme_activity_type: u.activityType,
          payment_terms_days: Math.max(0, Math.min(365, Math.round(u.defaultCreditPeriod || 30))),
          maintain_bill_by_bill: u.maintainBillByBill,
        })
        .where(and(eq(partyProfiles.tenant_id, tenantId), eq(partyProfiles.id, u.partyId)))
        .returning({ id: partyProfiles.id });
      updated += res.length;
    }
  });
  return updated;
}

export async function updateVoucherAuditState(
  tenantId: string,
  voucherIds: string[],
  patch: {
    auditStatus?: string;
    auditNote?: string;
    isManuallySampled?: boolean;
  }
) {
  await ensureErpSchemaReady();
  if (voucherIds.length === 0) return 0;
  const setObj: Partial<typeof vouchers.$inferInsert> = {};
  if (patch.auditStatus !== undefined) setObj.audit_status = patch.auditStatus;
  if (patch.auditNote !== undefined) setObj.audit_note = patch.auditNote;
  if (patch.isManuallySampled !== undefined) setObj.is_manually_sampled = patch.isManuallySampled;
  const res = await db
    .update(vouchers)
    .set(setObj)
    .where(and(eq(vouchers.tenant_id, tenantId), inArray(vouchers.id, voucherIds)))
    .returning({ id: vouchers.id });
  return res.length;
}
