import { NextResponse, connection } from "next/server";
import { and, asc, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";
import { chartOfAccounts, db, inventoryItems, inventoryMovements, journalLines, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m || m < 1 || m > 12) return ym;
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

function norm(s: string | null | undefined): string {
  return String(s || "").trim().toLowerCase();
}

function matchesGroup(
  acc: typeof chartOfAccounts.$inferSelect,
  groupKey: string
): boolean {
  const k = norm(groupKey);
  if (!k) return true;
  const ag = norm(acc.account_group);
  const sg = norm(acc.sub_group);
  const pg = norm(acc.parent_group_name);
  const nm = norm(acc.name);

  if (k === "direct_expenses" || k === "direct expenses" || k === "direct expenses / cogs") {
    return (
      ag === "expense" &&
      /purchase|direct|cogs|cost of goods|freight|customs|wages|manufactur|trading/.test(`${sg} ${pg} ${nm}`)
    );
  }
  if (k === "indirect_expenses" || k === "indirect expenses") {
    return (
      ag === "expense" &&
      !/purchase|direct|cogs|cost of goods|freight|customs|wages|manufactur|trading/.test(`${sg} ${pg} ${nm}`)
    );
  }
  if (k === "direct_income" || k === "sales / direct income" || k === "direct income") {
    return ag === "revenue" && /sale|direct|operating|turnover|export|service revenue/.test(`${sg} ${pg} ${nm}`);
  }
  if (k === "indirect_income" || k === "indirect incomes" || k === "indirect income") {
    return ag === "revenue" && !/sale|direct|operating|turnover|export|service revenue/.test(`${sg} ${pg} ${nm}`);
  }
  if (k === "cash_and_bank" || k === "cash / bank" || k === "cash_flow_in" || k === "cash_flow_out" || k === "cash_flow_all") {
    return (
      Boolean(acc.is_bank_account) ||
      /cash|bank|hdfc|icici|sbi|axis|kotak|overdraft|\bod\b|\bcc\b/.test(`${sg} ${pg} ${nm}`)
    );
  }
  if (k === "working_capital" || k === "funds_flow_source" || k === "funds_flow_application" || k === "funds_flow_all") {
    return ag === "asset" || ag === "liability" || ag === "equity";
  }
  if (k === "all_pnl" || k === "gross_profit" || k === "net_profit" || k === "profit & loss a/c (current period)") {
    return ag === "revenue" || ag === "expense";
  }
  if (k === "all_assets" || k === "assets") return ag === "asset";
  if (k === "all_liabilities" || k === "liabilities & equity") return ag === "liability" || ag === "equity";

  return (
    pg === k ||
    sg === k ||
    ag === k ||
    pg.includes(k) ||
    sg.includes(k) ||
    nm === k
  );
}

function classifyGeoAndRate(v: typeof vouchers.$inferSelect): { geo: string; rate: number } {
  const tx = Math.abs(Number(v.taxable_amount || 0));
  const gst = Math.abs(
    Number(v.gst_amount || 0) ||
      Number(v.cgst_amount || 0) + Number(v.sgst_amount || 0) + Number(v.igst_amount || 0)
  );
  const rawRate = tx > 0 ? Math.round((gst / tx) * 100) : 0;
  const snapRates = [0, 3, 5, 12, 18, 28, 40];
  const snapped = snapRates.reduce((best, r) => (Math.abs(r - rawRate) < Math.abs(best - rawRate) ? r : best), 0);
  const isImp = Boolean(v.is_import) || v.gst_return_section === "IMPG" || Boolean(v.bill_of_entry_no);
  const isExp = /export|sez/i.test(`${v.gst_return_section || ""} ${v.voucher_sub_type || ""}`);
  const isInter = Number(v.igst_amount || 0) > 0;
  const geo = isImp ? "Import (IMPG)" : isExp ? "Export / SEZ" : isInter ? "Outside State (IGST)" : "Local (Intra-State)";
  return { geo, rate: snapped };
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const tenantId = url.searchParams.get("tenantId") || "";
  if (!tenantId || !UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID is required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const entityIdsParam = (url.searchParams.get("entityIds") || "").trim();
  const rawEntityIds = entityIdsParam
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
  const fromDate = (url.searchParams.get("fromDate") || "").trim();
  const toDate = (url.searchParams.get("toDate") || "").trim();
  const mode = (url.searchParams.get("mode") || "GROUP").toUpperCase();
  const accountIdRaw = (url.searchParams.get("accountId") || "").trim();
  const accountId = UUID_RE.test(accountIdRaw) ? accountIdRaw : "";
  const accountName = (url.searchParams.get("accountName") || "").trim();
  const groupName = (url.searchParams.get("groupName") || "").trim();
  const voucherType = (url.searchParams.get("voucherType") || "").trim().toUpperCase();
  const supplyGeo = (url.searchParams.get("supplyGeo") || "").trim();
  const gstRateParam = url.searchParams.get("gstRate");
  const gstRateRaw = gstRateParam !== null && gstRateParam !== "" ? Number(gstRateParam.replace(/[^0-9.]/g, "")) : NaN;
  const gstRateNum = Number.isFinite(gstRateRaw) && gstRateRaw >= 0 && gstRateRaw <= 100 ? gstRateRaw : null;
  const month = (url.searchParams.get("month") || "").trim(); // YYYY-MM
  const viewMode = (url.searchParams.get("view") || "").trim().toLowerCase();

  try {
  // Dedicated Stock-in-Hand / Closing Stock valuation drilldown backed by inventory_items & inventory_movements
  // (avoids falling through to voucher totals when no GL group is named "Stock-in-Hand")
  const normGroupKey = norm(groupName);
  if (
    mode === "GROUP" &&
    (normGroupKey === "stock-in-hand" || normGroupKey === "stock_in_hand" || normGroupKey === "closing stock" || normGroupKey === "inventory")
  ) {
    const itemConds = [eq(inventoryItems.tenant_id, tenantId)];
    if (entityIds.length > 0) itemConds.push(inArray(inventoryItems.entity_id, entityIds));
    const items = await db.select().from(inventoryItems).where(and(...itemConds));
    const itemById = new Map(items.map((it) => [it.id, it]));

    const movConds = [eq(inventoryMovements.tenant_id, tenantId)];
    if (entityIds.length > 0) movConds.push(inArray(inventoryMovements.entity_id, entityIds));
    const isMonthMode = Boolean(month && /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(month));
    if (isMonthMode) {
      const [yy, mm] = month.split("-").map(Number);
      const lastDay = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
      movConds.push(gte(inventoryMovements.movement_date, `${month}-01`));
      movConds.push(lte(inventoryMovements.movement_date, `${month}-${String(lastDay).padStart(2, "0")}`));
    } else if (toDate && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(toDate)) {
      movConds.push(lte(inventoryMovements.movement_date, toDate));
    }
    const movs = await db
      .select()
      .from(inventoryMovements)
      .where(and(...movConds))
      .orderBy(asc(inventoryMovements.movement_date));

    const vIds = Array.from(new Set(movs.map((m) => m.voucher_id).filter((id): id is string => Boolean(id))));
    const vMap = new Map<string, typeof vouchers.$inferSelect>();
    for (let i = 0; i < vIds.length; i += 2000) {
      const chunk = await db
        .select()
        .from(vouchers)
        .where(and(eq(vouchers.tenant_id, tenantId), inArray(vouchers.id, vIds.slice(i, i + 2000))));
      for (const v of chunk) vMap.set(v.id, v);
    }

    const movSigned = (m: typeof inventoryMovements.$inferSelect) => {
      const rawVal = Math.abs(Number(m.total_value || 0)) || Math.abs(Number(m.qty || 0) * Number(m.unit_cost || 0));
      const mt = String(m.movement_type || "").toUpperCase();
      if (mt === "OUTWARD" || mt === "TRANSFER_OUT") return { dr: 0, cr: rawVal };
      if (mt === "PHYSICAL_ADJUST") {
        const diff = Number(m.batch_phys_diff || 0);
        return diff < 0 ? { dr: 0, cr: rawVal } : { dr: rawVal, cr: 0 };
      }
      return { dr: rawVal, cr: 0 };
    };

    const validMovs = movs.filter((m) => {
      if (!m.voucher_id) return true;
      const v = vMap.get(m.voucher_id);
      return !v || v.status === "POSTED";
    });

    if (isMonthMode) {
      const byKey = new Map<string, { v: typeof vouchers.$inferSelect | null; key: string; date: string; debit: number; credit: number; items: Set<string>; count: number }>();
      for (const m of validMovs) {
        const v = m.voucher_id ? vMap.get(m.voucher_id) ?? null : null;
        const k = v ? v.id : `mov-${m.id}`;
        const cur = byKey.get(k) ?? { v, key: k, date: v?.posting_date || m.movement_date, debit: 0, credit: 0, items: new Set<string>(), count: 0 };
        const { dr, cr } = movSigned(m);
        cur.debit = Number((cur.debit + dr).toFixed(2));
        cur.credit = Number((cur.credit + cr).toFixed(2));
        const it = itemById.get(m.item_id);
        if (it?.name) cur.items.add(it.name);
        cur.count += 1;
        byKey.set(k, cur);
      }
      const voucherRows = Array.from(byKey.values())
        .map((r) => ({
          voucherId: r.v ? r.v.id : "",
          voucherNumber: r.v?.voucher_number || "STK-ADJ",
          voucherType: r.v?.voucher_type || "STOCK_JOURNAL",
          voucherSubType: r.v?.voucher_sub_type || `${r.count} line(s)`,
          postingDate: r.date,
          partyName: r.v?.party_name || Array.from(r.items).slice(0, 2).join(", "),
          narration: r.v?.narration || `Inventory movement: ${Array.from(r.items).slice(0, 3).join(", ")}`,
          status: r.v?.status || "POSTED",
          taxableAmount: Number(r.v?.taxable_amount || r.debit || r.credit),
          gstAmount: Number(r.v?.gst_amount || 0),
          totalAmount: Number(r.v?.total_amount || Math.max(r.debit, r.credit)),
          debit: r.debit,
          credit: r.credit,
          netEffect: Number((r.debit - r.credit).toFixed(2)),
          matchedLedgers: Array.from(r.items).slice(0, 5),
          effectSummary: [
            r.debit > 0 ? `Inward ₹${r.debit.toLocaleString("en-IN")}` : "",
            r.credit > 0 ? `Outward ₹${r.credit.toLocaleString("en-IN")}` : "",
          ].filter(Boolean).join("  ⇄  "),
          allLegs: [],
        }))
        .sort((a, b) => a.postingDate.localeCompare(b.postingDate) || a.voucherNumber.localeCompare(b.voucherNumber));
      return NextResponse.json({
        level: "MONTH_VOUCHERS",
        isInventoryFlow: true,
        month,
        monthLabel: formatMonthLabel(month),
        totalDebit: Number(voucherRows.reduce((s, r) => s + r.debit, 0).toFixed(2)),
        totalCredit: Number(voucherRows.reduce((s, r) => s + r.credit, 0).toFixed(2)),
        voucherCount: voucherRows.length,
        vouchers: voucherRows,
      });
    }

    const mAgg = new Map<string, { debit: number; credit: number; vIds: Set<string>; txnCount: number }>();
    const skuAgg = new Map<string, { name: string; sku: string; dr: number; cr: number; vIds: Set<string>; closingVal: number }>();
    const hasFrom = Boolean(fromDate && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(fromDate));
    for (const m of validMovs) {
      const { dr, cr } = movSigned(m);
      if (hasFrom && m.movement_date < fromDate) {
        continue;
      }
      const mk = (m.movement_date || "").slice(0, 7);
      if (!/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(mk)) continue;
      const mc = mAgg.get(mk) ?? { debit: 0, credit: 0, vIds: new Set<string>(), txnCount: 0 };
      mc.debit = Number((mc.debit + dr).toFixed(2));
      mc.credit = Number((mc.credit + cr).toFixed(2));
      mc.vIds.add(m.voucher_id || `mov-${m.id}`);
      mc.txnCount += 1;
      mAgg.set(mk, mc);

      const it = itemById.get(m.item_id);
      const sc = skuAgg.get(m.item_id) ?? {
        name: it?.name || "Unknown Item",
        sku: it?.sku || "",
        dr: 0,
        cr: 0,
        vIds: new Set<string>(),
        closingVal: it ? Number(Math.max(0, Number(it.qty_on_hand || 0) * Number(it.avg_cost || 0)).toFixed(2)) : 0,
      };
      sc.dr = Number((sc.dr + dr).toFixed(2));
      sc.cr = Number((sc.cr + cr).toFixed(2));
      sc.vIds.add(m.voucher_id || `mov-${m.id}`);
      skuAgg.set(m.item_id, sc);
    }

    // Use inventory_items closing valuation (qty_on_hand * avg_cost) directly so it reconciles 1:1 with Balance Sheet / Trading A/c.
    // Do NOT compute running opening/closing balance from (INWARD - OUTWARD) because historical OUTWARD total_value records sales bill value, not FIFO cost.
    const masterClosingVal = Number(
      items.reduce((s, it) => s + Math.max(0, Number(it.qty_on_hand || 0) * Number(it.avg_cost || 0)), 0).toFixed(2)
    );
    const totalIn = Number(Array.from(mAgg.values()).reduce((s, r) => s + r.debit, 0).toFixed(2));
    const totalOut = Number(Array.from(mAgg.values()).reduce((s, r) => s + r.credit, 0).toFixed(2));
    const monthlyRows = Array.from(mAgg.keys()).sort().map((mk) => {
      const m = mAgg.get(mk)!;
      return {
        monthKey: mk,
        monthLabel: formatMonthLabel(mk),
        openingBalance: 0,
        debit: m.debit,
        credit: m.credit,
        netEffect: Number((m.debit - m.credit).toFixed(2)),
        closingBalance: 0,
        voucherCount: m.vIds.size,
        txnCount: m.txnCount,
      };
    });
    const ledgerBreakdown = Array.from(skuAgg.entries())
      .map(([id, s]) => ({
        accountId: id,
        accountName: s.name,
        glCode: s.sku,
        debit: s.dr,
        credit: s.cr,
        netBalance: s.closingVal,
        voucherCount: s.vIds.size,
      }))
      .sort((a, b) => b.netBalance - a.netBalance || b.debit - a.debit)
      .slice(0, 150);

    return NextResponse.json({
      level: "MONTH_SUMMARY",
      isInventoryFlow: true,
      openingBalance: 0,
      totalDebit: totalIn,
      totalCredit: totalOut,
      closingBalance: masterClosingVal,
      totalVouchers: new Set(validMovs.filter((m) => !hasFrom || m.movement_date >= fromDate).map((m) => m.voucher_id || `mov-${m.id}`)).size,
      matchedAccountsCount: items.length,
      monthlyRows,
      ledgerBreakdown,
    });
  }

  const accConds = [eq(chartOfAccounts.tenant_id, tenantId)];
  if (entityIds.length > 0) accConds.push(inArray(chartOfAccounts.entity_id, entityIds));
  const allAccounts = await db.select().from(chartOfAccounts).where(and(...accConds));
  const accById = new Map(allAccounts.map((a) => [a.id, a]));

  // Resolve target account IDs (empty = voucher-level filter mode)
  let targetAccountIds: string[] | null = null;
  let openingSeed = 0;

  if (mode === "ACCOUNT" || accountId || accountName) {
    let matched = accountId ? allAccounts.filter((a) => a.id === accountId) : [];
    if (matched.length === 0 && accountName) {
      const target = norm(accountName);
      matched = allAccounts.filter((a) => norm(a.name) === target);
      if (matched.length === 0) {
        matched = allAccounts.filter((a) => norm(a.name).includes(target));
      }
    }
    if (matched.length > 0) {
      targetAccountIds = matched.map((a) => a.id);
      openingSeed = matched.reduce((s, a) => {
        const op = Number(a.opening_balance || 0);
        return s + (String(a.opening_balance_type || "DR").toUpperCase() === "CR" ? -op : op);
      }, 0);
    } else {
      // Explicitly empty so missing account never falls through to summing ALL vouchers
      targetAccountIds = [];
    }
  } else if (
    mode === "GROUP" ||
    mode === "PNL_SECTION" ||
    mode === "CASH_FLOW" ||
    mode === "FUNDS_FLOW"
  ) {
    const key =
      groupName ||
      (mode === "CASH_FLOW"
        ? "cash_and_bank"
        : mode === "FUNDS_FLOW"
          ? "working_capital"
          : "");
    if (key) {
      const matched = allAccounts.filter((a) => matchesGroup(a, key));
      targetAccountIds = matched.map((a) => a.id);
      openingSeed = matched.reduce((s, a) => {
        const op = Number(a.opening_balance || 0);
        return s + (String(a.opening_balance_type || "DR").toUpperCase() === "CR" ? -op : op);
      }, 0);
    }
  }

  // Fold posted journal movements strictly BEFORE period start into openingSeed so brought-forward balances are exact!
  const effectivePeriodStart =
    month && /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(month)
      ? `${month}-01`
      : fromDate && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(fromDate)
        ? fromDate
        : "";
  if (targetAccountIds && targetAccountIds.length > 0 && effectivePeriodStart) {
    const preRows = await db
      .select({
        netDr: sql<string>`COALESCE(SUM(${journalLines.debit}::numeric - ${journalLines.credit}::numeric), 0)::numeric`,
      })
      .from(journalLines)
      .innerJoin(vouchers, eq(journalLines.voucher_id, vouchers.id))
      .where(
        and(
          eq(journalLines.tenant_id, tenantId),
          eq(vouchers.tenant_id, tenantId),
          eq(vouchers.status, "POSTED"),
          ...(entityIds.length > 0 ? [inArray(vouchers.entity_id, entityIds)] : []),
          inArray(journalLines.account_id, targetAccountIds),
          lt(vouchers.posting_date, effectivePeriodStart)
        )
      )
      .catch(() => [{ netDr: "0" }]);
    openingSeed = Number((openingSeed + Number(preRows[0]?.netDr ?? 0)).toFixed(2));
  }

  // Fetch strictly POSTED vouchers so drilldowns reconcile 1:1 with Trial Balance / P&L / Balance Sheet
  const vConds = [eq(vouchers.tenant_id, tenantId), eq(vouchers.status, "POSTED")];
  if (entityIds.length > 0) vConds.push(inArray(vouchers.entity_id, entityIds));
  if (month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    const [yy, mm] = month.split("-").map(Number);
    const lastDay = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    vConds.push(gte(vouchers.posting_date, `${month}-01`));
    vConds.push(lte(vouchers.posting_date, `${month}-${String(lastDay).padStart(2, "0")}`));
  } else {
    if (fromDate && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(fromDate)) vConds.push(gte(vouchers.posting_date, fromDate));
    if (toDate && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(toDate)) vConds.push(lte(vouchers.posting_date, toDate));
  }
  if (voucherType && voucherType !== "ALL") {
    vConds.push(eq(vouchers.voucher_type, voucherType));
  }

  // Fast indexed path when drilling specific ledger(s)/group(s): fetch ONLY vouchers touched by targetAccountIds!
  let matchedVouchers: Array<typeof vouchers.$inferSelect> = [];
  if (targetAccountIds && targetAccountIds.length === 0) {
    matchedVouchers = [];
  } else if (targetAccountIds && targetAccountIds.length > 0 && targetAccountIds.length <= 200) {
    const hitVchIdRows = await db
      .selectDistinct({ voucherId: journalLines.voucher_id })
      .from(journalLines)
      .where(
        and(
          eq(journalLines.tenant_id, tenantId),
          ...(entityIds.length > 0 ? [inArray(journalLines.entity_id, entityIds)] : []),
          inArray(journalLines.account_id, targetAccountIds)
        )
      );
    const hitIds = hitVchIdRows.map((r) => r.voucherId);
    if (hitIds.length > 0) {
      const parts: Array<typeof vouchers.$inferSelect> = [];
      for (let i = 0; i < hitIds.length; i += 2500) {
        const chunk = await db
          .select()
          .from(vouchers)
          .where(and(...vConds, inArray(vouchers.id, hitIds.slice(i, i + 2500))));
        parts.push(...chunk);
      }
      matchedVouchers = parts.sort(
        (a, b) => a.posting_date.localeCompare(b.posting_date) || a.voucher_number.localeCompare(b.voucher_number)
      );
    }
  } else {
    matchedVouchers = await db
      .select()
      .from(vouchers)
      .where(and(...vConds))
      .orderBy(asc(vouchers.posting_date), asc(vouchers.voucher_number));
  }

  if (mode === "PAYROLL") {
    matchedVouchers = matchedVouchers.filter(
      (v) =>
        v.voucher_type === "PAYROLL" ||
        /salary|payroll|wages|epf|esic/i.test(`${v.voucher_sub_type || ""} ${v.narration || ""}`)
    );
  }
  if (mode === "GST_MATRIX" && (supplyGeo || gstRateNum !== null)) {
    matchedVouchers = matchedVouchers.filter((v) => {
      const { geo, rate } = classifyGeoAndRate(v);
      if (supplyGeo && geo !== supplyGeo) return false;
      if (gstRateNum !== null && !Number.isNaN(gstRateNum) && rate !== gstRateNum) return false;
      return true;
    });
  }
  if (mode === "CASH_FLOW" && groupName) {
    const gk = norm(groupName);
    // Filter voucher flow directions if caller specified inflow vs outflow
    if (gk.includes("inflow") || gk === "receipts") {
      // handled per-line below
    }
  }

  const vById = new Map(matchedVouchers.map((v) => [v.id, v]));
  const voucherIds = matchedVouchers.map((v) => v.id);

  // Pull journal lines cleanly WITHOUT 5000-voucher truncation when drilling specific account(s)/group(s)!
  let jLines: Array<typeof journalLines.$inferSelect> = [];
  if (targetAccountIds && targetAccountIds.length > 0) {
    const targetLines = await db
      .select()
      .from(journalLines)
      .where(
        and(
          eq(journalLines.tenant_id, tenantId),
          ...(entityIds.length > 0 ? [inArray(journalLines.entity_id, entityIds)] : []),
          inArray(journalLines.account_id, targetAccountIds)
        )
      );
    const hitVoucherIds = Array.from(
      new Set(targetLines.map((l) => l.voucher_id).filter((id) => vById.has(id)))
    );
    if (month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && hitVoucherIds.length > 0) {
      // In Month Vouchers level, fetch ALL Dr/Cr legs in chunks (no 5,000-voucher truncation!)
      for (let i = 0; i < hitVoucherIds.length; i += 2500) {
        const chunk = await db
          .select()
          .from(journalLines)
          .where(
            and(
              eq(journalLines.tenant_id, tenantId),
              inArray(journalLines.voucher_id, hitVoucherIds.slice(i, i + 2500))
            )
          );
        jLines.push(...chunk);
      }
    } else {
      jLines = targetLines.filter((l) => vById.has(l.voucher_id));
    }
  } else if (voucherIds.length > 0) {
    for (let i = 0; i < voucherIds.length; i += 2500) {
      const chunk = await db
        .select()
        .from(journalLines)
        .where(
          and(
            eq(journalLines.tenant_id, tenantId),
            inArray(journalLines.voucher_id, voucherIds.slice(i, i + 2500))
          )
        );
      jLines.push(...chunk);
    }
  }

  // Group ALL journal lines by voucher so users can inspect the exact Dr/Cr effect on every voucher
  const allLegsByVoucher = new Map<
    string,
    Array<{ accountId: string; accountName: string; glCode: string; debit: number; credit: number }>
  >();
  for (const jl of jLines) {
    const acc = accById.get(jl.account_id);
    const list = allLegsByVoucher.get(jl.voucher_id) ?? [];
    list.push({
      accountId: jl.account_id,
      accountName: acc?.name || "Unknown Ledger",
      glCode: acc?.gl_code || "",
      debit: Number(jl.debit || 0),
      credit: Number(jl.credit || 0),
    });
    allLegsByVoucher.set(jl.voucher_id, list);
  }

  const targetSet = targetAccountIds ? new Set(targetAccountIds) : null;
  const flowFilter = norm(groupName);
  const onlyInflow = mode === "CASH_FLOW" && (flowFilter.includes("inflow") || flowFilter.includes("source"));
  const onlyOutflow = mode === "CASH_FLOW" && (flowFilter.includes("outflow") || flowFilter.includes("application"));

  // Compute relevant lines per mode
  const relevantLines: Array<{
    voucher: typeof vouchers.$inferSelect;
    accountId: string;
    accountName: string;
    debit: number;
    credit: number;
  }> = [];

  if (targetSet !== null) {
    if (targetSet.size > 0) {
      for (const jl of jLines) {
        if (!targetSet.has(jl.account_id)) continue;
        const v = vById.get(jl.voucher_id);
        if (!v) continue;
        const dr = Number(jl.debit || 0);
        const cr = Number(jl.credit || 0);
        if (onlyInflow && dr <= 0) continue;
        if (onlyOutflow && cr <= 0) continue;
        const acc = accById.get(jl.account_id);
        relevantLines.push({
          voucher: v,
          accountId: jl.account_id,
          accountName: acc?.name || "Ledger",
          debit: dr,
          credit: cr,
        });
      }
    }
  } else {
    // Voucher-level fallback (e.g., GST matrix, Payroll, Register, or voucher without matched GL)
    for (const v of matchedVouchers) {
      const legs = allLegsByVoucher.get(v.id) ?? [];
      if (legs.length > 0 && targetSet === null) {
        const amt = Math.abs(Number(v.total_amount || 0));
        relevantLines.push({
          voucher: v,
          accountId: legs[0].accountId,
          accountName: v.party_name || legs[0].accountName,
          debit: v.voucher_type === "PURCHASE" || v.voucher_type === "PAYMENT" || v.voucher_type === "EXPENSE" || v.voucher_type === "PAYROLL" ? amt : 0,
          credit: v.voucher_type === "SALES" || v.voucher_type === "RECEIPT" ? amt : 0,
        });
      } else {
        const amt = Math.abs(Number(v.total_amount || 0));
        relevantLines.push({
          voucher: v,
          accountId: "",
          accountName: v.party_name || v.voucher_type,
          debit: amt,
          credit: 0,
        });
      }
    }
  }

  // LEVEL 3: MONTH_VOUCHERS (also supports custom date-range voucher list when view=vouchers!)
  if ((month && /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(month)) || viewMode === "vouchers") {
    const byVoucher = new Map<
      string,
      {
        voucher: typeof vouchers.$inferSelect;
        debit: number;
        credit: number;
        matchedAccounts: Set<string>;
      }
    >();
    for (const rl of relevantLines) {
      const cur = byVoucher.get(rl.voucher.id) ?? {
        voucher: rl.voucher,
        debit: 0,
        credit: 0,
        matchedAccounts: new Set<string>(),
      };
      cur.debit = Number((cur.debit + rl.debit).toFixed(2));
      cur.credit = Number((cur.credit + rl.credit).toFixed(2));
      if (rl.accountName) cur.matchedAccounts.add(rl.accountName);
      byVoucher.set(rl.voucher.id, cur);
    }

    const voucherRows = Array.from(byVoucher.values())
      .map(({ voucher: v, debit, credit, matchedAccounts }) => {
        const allLegs = allLegsByVoucher.get(v.id) ?? [];
        const drSummary = allLegs
          .filter((l) => l.debit > 0)
          .slice(0, 3)
          .map((l) => `Dr ₹${l.debit.toLocaleString("en-IN")} ${l.accountName}`)
          .join(", ");
        const crSummary = allLegs
          .filter((l) => l.credit > 0)
          .slice(0, 3)
          .map((l) => `Cr ₹${l.credit.toLocaleString("en-IN")} ${l.accountName}`)
          .join(", ");
        return {
          voucherId: v.id,
          voucherNumber: v.voucher_number,
          voucherType: v.voucher_type,
          voucherSubType: v.voucher_sub_type || "",
          postingDate: v.posting_date,
          partyName: v.party_name || "",
          narration: v.narration || "",
          status: v.status,
          taxableAmount: Number(v.taxable_amount || 0),
          gstAmount: Number(v.gst_amount || 0),
          totalAmount: Number(v.total_amount || 0),
          debit,
          credit,
          netEffect: Number((debit - credit).toFixed(2)),
          matchedLedgers: Array.from(matchedAccounts),
          effectSummary: [drSummary, crSummary].filter(Boolean).join("  ⇄  "),
          allLegs,
        };
      })
      .sort((a, b) => a.postingDate.localeCompare(b.postingDate) || a.voucherNumber.localeCompare(b.voucherNumber));

    return NextResponse.json({
      level: "MONTH_VOUCHERS",
      month: month || "CUSTOM",
      monthLabel: month ? formatMonthLabel(month) : `${fromDate || "Start"} → ${toDate || "Today"}`,
      totalDebit: Number(voucherRows.filter((r) => r.status === "POSTED").reduce((s, r) => s + r.debit, 0).toFixed(2)),
      totalCredit: Number(voucherRows.filter((r) => r.status === "POSTED").reduce((s, r) => s + r.credit, 0).toFixed(2)),
      voucherCount: voucherRows.length,
      vouchers: voucherRows,
    });
  }

  // LEVEL 2: MONTH_SUMMARY (+ ledger breakdown when drilling a Group/Section)
  const monthAgg = new Map<
    string,
    { debit: number; credit: number; voucherIds: Set<string>; txnCount: number }
  >();
  const ledgerAgg = new Map<
    string,
    { accountId: string; accountName: string; glCode: string; debit: number; credit: number; voucherIds: Set<string> }
  >();

  for (const rl of relevantLines) {
    const mk = (rl.voucher.posting_date || "").slice(0, 7);
    if (!/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(mk)) continue;
    const isPosted = rl.voucher.status === "POSTED";
    const mc = monthAgg.get(mk) ?? { debit: 0, credit: 0, voucherIds: new Set<string>(), txnCount: 0 };
    if (isPosted) {
      mc.debit = Number((mc.debit + rl.debit).toFixed(2));
      mc.credit = Number((mc.credit + rl.credit).toFixed(2));
    }
    mc.voucherIds.add(rl.voucher.id);
    mc.txnCount += 1;
    monthAgg.set(mk, mc);

    if (rl.accountId) {
      const lc = ledgerAgg.get(rl.accountId) ?? {
        accountId: rl.accountId,
        accountName: rl.accountName,
        glCode: accById.get(rl.accountId)?.gl_code || "",
        debit: 0,
        credit: 0,
        voucherIds: new Set<string>(),
      };
      if (isPosted) {
        lc.debit = Number((lc.debit + rl.debit).toFixed(2));
        lc.credit = Number((lc.credit + rl.credit).toFixed(2));
      }
      lc.voucherIds.add(rl.voucher.id);
      ledgerAgg.set(rl.accountId, lc);
    }
  }

  const sortedMonths = Array.from(monthAgg.keys()).sort();
  let running = openingSeed;
  const monthlyRows = sortedMonths.map((mk) => {
    const m = monthAgg.get(mk)!;
    const opening = Number(running.toFixed(2));
    running = Number((running + m.debit - m.credit).toFixed(2));
    return {
      monthKey: mk,
      monthLabel: formatMonthLabel(mk),
      openingBalance: opening,
      debit: m.debit,
      credit: m.credit,
      netEffect: Number((m.debit - m.credit).toFixed(2)),
      closingBalance: running,
      voucherCount: m.voucherIds.size,
      txnCount: m.txnCount,
    };
  });

  const ledgerBreakdown = Array.from(ledgerAgg.values())
    .map((l) => ({
      accountId: l.accountId,
      accountName: l.accountName,
      glCode: l.glCode,
      debit: l.debit,
      credit: l.credit,
      netBalance: Number((l.debit - l.credit).toFixed(2)),
      voucherCount: l.voucherIds.size,
    }))
    .sort((a, b) => Math.max(Math.abs(b.debit), Math.abs(b.credit)) - Math.max(Math.abs(a.debit), Math.abs(a.credit)));

  // When selected FY has 0 entries, report exact date span where posted entries actually exist
  let availableRange: { minDate: string; maxDate: string; totalCount: number } | null = null;
  if (monthlyRows.length === 0 && targetAccountIds && targetAccountIds.length > 0) {
    const rangeRes = await db
      .select({
        minDate: sql<string>`COALESCE(MIN(${vouchers.posting_date}), '')`,
        maxDate: sql<string>`COALESCE(MAX(${vouchers.posting_date}), '')`,
        totalCount: sql<number>`COUNT(DISTINCT ${vouchers.id})::int`,
      })
      .from(journalLines)
      .innerJoin(vouchers, eq(journalLines.voucher_id, vouchers.id))
      .where(
        and(
          eq(journalLines.tenant_id, tenantId),
          eq(vouchers.tenant_id, tenantId),
          eq(vouchers.status, "POSTED"),
          ...(entityIds.length > 0 ? [inArray(vouchers.entity_id, entityIds)] : []),
          inArray(journalLines.account_id, targetAccountIds)
        )
      )
      .catch(() => []);
    if (rangeRes[0] && Number(rangeRes[0].totalCount || 0) > 0) {
      availableRange = {
        minDate: String(rangeRes[0].minDate || ""),
        maxDate: String(rangeRes[0].maxDate || ""),
        totalCount: Number(rangeRes[0].totalCount || 0),
      };
    }
  }

  return NextResponse.json({
    level: "MONTH_SUMMARY",
    openingBalance: Number(openingSeed.toFixed(2)),
    totalDebit: Number(monthlyRows.reduce((s, r) => s + r.debit, 0).toFixed(2)),
    totalCredit: Number(monthlyRows.reduce((s, r) => s + r.credit, 0).toFixed(2)),
    closingBalance: Number(running.toFixed(2)),
    totalVouchers: new Set(relevantLines.map((rl) => rl.voucher.id)).size,
    matchedAccountsCount: targetAccountIds?.length ?? 0,
    availableRange,
    monthlyRows,
    ledgerBreakdown,
  });
  } catch (err) {
    console.error("[report-drilldown]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Drill-down query failed" },
      { status: 500 }
    );
  }
}
