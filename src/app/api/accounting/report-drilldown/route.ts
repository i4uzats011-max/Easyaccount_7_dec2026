import { NextResponse, connection } from "next/server";
import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import { chartOfAccounts, db, journalLines, vouchers } from "@/db";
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

  try {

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

  let matchedVouchers = await db
    .select()
    .from(vouchers)
    .where(and(...vConds))
    .orderBy(asc(vouchers.posting_date), asc(vouchers.voucher_number));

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
      // In Month Vouchers level, fetch ALL Dr/Cr legs for the matched vouchers so full journal effect displays!
      jLines = await db
        .select()
        .from(journalLines)
        .where(
          and(
            eq(journalLines.tenant_id, tenantId),
            inArray(journalLines.voucher_id, hitVoucherIds.slice(0, 5000))
          )
        );
    } else {
      jLines = targetLines.filter((l) => vById.has(l.voucher_id));
    }
  } else if (voucherIds.length > 0) {
    jLines = await db
      .select()
      .from(journalLines)
      .where(
        and(
          eq(journalLines.tenant_id, tenantId),
          inArray(journalLines.voucher_id, voucherIds.slice(0, 5000))
        )
      );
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

  if (targetSet !== null && targetSet.size > 0) {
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

  // LEVEL 3: MONTH_VOUCHERS
  if (month && /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(month)) {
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
      month,
      monthLabel: formatMonthLabel(month),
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

  return NextResponse.json({
    level: "MONTH_SUMMARY",
    openingBalance: Number(openingSeed.toFixed(2)),
    totalDebit: Number(monthlyRows.reduce((s, r) => s + r.debit, 0).toFixed(2)),
    totalCredit: Number(monthlyRows.reduce((s, r) => s + r.credit, 0).toFixed(2)),
    closingBalance: Number(running.toFixed(2)),
    totalVouchers: new Set(relevantLines.map((rl) => rl.voucher.id)).size,
    matchedAccountsCount: targetAccountIds?.length ?? 0,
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
