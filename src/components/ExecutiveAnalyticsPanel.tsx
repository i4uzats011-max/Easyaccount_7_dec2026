"use client";

import { useMemo, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import { Activity, AlertTriangle, CheckCircle2, RefreshCw, ShieldCheck, TrendingUp } from "lucide-react";
import type { GlAccount, InventoryItem, InventoryMovement, Voucher } from "@/db/schema";
import {
  A2Z_REPORTS_CATALOG,
  FORM_3CD_CLAUSES_SUMMARY,
} from "@/lib/a2z-reports-catalog";
import { computeAdvanceTaxSchedule, type TaxEntityConstitution } from "@/lib/advance-tax-engine";
import {
  buildPartyAndStockCrossAnalysis,
  classifyStockMovementVelocity,
  computeGstRefundEligibility,
} from "@/lib/advanced-stock-gst-analytics";
import { buildUnifiedErpAlerts } from "@/lib/unified-alerts-hub";
import {
  CREDIT_DEBIT_NOTE_CATALOG,
  buildCreditOrDebitNote,
  type NoteReasonCode,
} from "@/lib/credit-debit-note-engine";
import { detectZScoreOutliers, runBenfordFirstDigitAudit } from "@/lib/data-science-analytics";
import { computeForexRevaluation } from "@/lib/forex-revaluation";
import { buildGstMonthlyComparisonSheet, parsePortalComparisonCsv } from "@/lib/gst-comparison-sheet";
import { runGstComplianceMonitor } from "@/lib/gst-compliance-monitor";
import { compareInventoryValuationMethods } from "@/lib/inventory-valuation";
import { computePredictiveCashFlowForecast } from "@/lib/predictive-cashflow";
import { computeComprehensiveRatioAnalysis } from "@/lib/ratio-analysis-suite";
import { scanTaxAuditRedFlags } from "@/lib/tax-audit-redflags";
import { optimizeWorkingCapital } from "@/lib/working-capital-optimizer";
import { buildBalanceSettlementAdvisor } from "@/lib/balance-settlement-advisor";
import { UniversalReportDrilldownModal, type DrilldownTarget } from "./UniversalReportDrilldownModal";

function fmt(n: number) {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

type ExecTab = "overview" | "settlement" | "a2z" | "alerts" | "stockparty" | "ratios" | "advtax" | "tdschallan" | "rulesync" | "gstcompliance" | "itccompare" | "notes" | "redflags" | "benford" | "forex" | "inventory" | "auditlog";

export function ExecutiveAnalyticsPanel({
  tenantId,
  accounts = [],
  trialBalance = [],
  inventoryValuation,
  vouchers,
  items,
  movements,
  revenue,
  expenses,
  cashClosing,
  onOpenVoucher,
}: {
  tenantId: string;
  accounts?: GlAccount[];
  trialBalance?: Array<{
    glCode?: string;
    name: string;
    accountGroup: string;
    subGroup: string;
    totalDebit: number;
    totalCredit: number;
    netBalance: number;
  }>;
  inventoryValuation?: number;
  vouchers: Voucher[];
  items: InventoryItem[];
  movements: Array<InventoryMovement & { item_name?: string | null; party_name?: string | null }>;
  revenue: number;
  expenses: number;
  cashClosing: number;
  onOpenVoucher?: (v: Voucher) => void;
}) {
  const [subTab, setSubTab] = useState<ExecTab>("overview");
  const [drillTarget, setDrillTarget] = useState<DrilldownTarget | null>(null);
  const [groupCoData, setGroupCoData] = useState<{
    groups: Array<{
      groupName: string;
      totalLenaDr: number;
      totalDenaCr: number;
      netBalance: number;
      companyCount: number;
      entries: Array<{ entityId: string; companyCode: string; companyName: string; ledgerName: string; accountId: string; lenaDr: number; denaCr: number; netSigned: number }>;
    }>;
    availablePartyLedgers: Array<{ accountId: string; name: string; companyCode: string; currentGroup: string }>;
  } | null>(null);
  const [tagLedgerName, setTagLedgerName] = useState("");
  const [tagGroupName, setTagGroupName] = useState("");
  const [groupMsg, setGroupMsg] = useState<string | null>(null);
  const settlementAdvisor = useMemo(
    () => buildBalanceSettlementAdvisor({ vouchers, accounts }),
    [vouchers, accounts]
  );

  async function loadGroupOfCompany() {
    try {
      const res = await fetch(`/api/accounting/group-of-company?tenantId=${encodeURIComponent(tenantId)}`, { cache: "no-store" });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.ok) setGroupCoData({ groups: j.groups ?? [], availablePartyLedgers: j.availablePartyLedgers ?? [] });
      else setGroupMsg(String(j.error || "Failed to load group balances"));
    } catch (err) {
      setGroupMsg(err instanceof Error ? err.message : "Network error loading group balances");
    }
  }

  async function saveGroupOfCompanyTag() {
    if (!tagLedgerName.trim() || !tagGroupName.trim()) return;
    setGroupMsg(null);
    try {
      const res = await fetch("/api/accounting/group-of-company", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, ledgerName: tagLedgerName.trim(), groupOfCompany: tagGroupName.trim() }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok) {
        setGroupMsg(`Tagged "${tagLedgerName.trim()}" → "${tagGroupName.trim()}" ✓`);
        setTagLedgerName("");
        await loadGroupOfCompany();
      } else {
        setGroupMsg(String(j.error || "Save failed"));
      }
    } catch (err) {
      setGroupMsg(err instanceof Error ? err.message : "Network error saving group tag");
    }
  }
  const [usdSpot, setUsdSpot] = useState("85");
  const [eurSpot, setEurSpot] = useState("92");
  const [portalCsvText, setPortalCsvText] = useState("");
  const [noteReason, setNoteReason] = useState<NoteReasonCode>("VALUE_REDUCTION_PRICE_DIFF");
  const [noteTaxable, setNoteTaxable] = useState("10000");
  const [noteGstRate, setNoteGstRate] = useState("18");
  const [noteInterState, setNoteInterState] = useState(false);
  const [notePartyName, setNotePartyName] = useState("Sample Party");
  const [taxConst, setTaxConst] = useState<TaxEntityConstitution>("COMPANY_115BAA");
  const [tdsCreditPaid, setTdsCreditPaid] = useState("0");
  const [advPaidQ1, setAdvPaidQ1] = useState("0");
  const [advPaidQ2, setAdvPaidQ2] = useState("0");
  const [advPaidQ3, setAdvPaidQ3] = useState("0");
  const [advPaidQ4, setAdvPaidQ4] = useState("0");
  const todayIstIso = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  const [tdsMonth, setTdsMonth] = useState(() => todayIstIso().slice(0, 7));
  const [tdsDrafts, setTdsDrafts] = useState<Array<{
    voucherId: string; voucherNo: string; postingDate: string; entityId: string; partyName: string;
    pan: string; panValid: boolean; sectionCode: string; formType: string; baseAmount: number;
    tdsRatePct: number; tdsAmount: number; sec206aaTriggered: boolean;
  }>>([]);
  const [tdsSelected, setTdsSelected] = useState<Set<string>>(new Set());
  const [tdsBsr, setTdsBsr] = useState("");
  const [tdsChallanNo, setTdsChallanNo] = useState("");
  const [tdsChallanDate, setTdsChallanDate] = useState(() => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10));
  const [tdsBusy, setTdsBusy] = useState(false);
  const [tdsMsg, setTdsMsg] = useState<string | null>(null);
  const [ruleState, setRuleState] = useState<{
    bundleHash: string;
    lastSyncedAt: string | null;
    packs: Array<{ domain: string; version: string; effectiveFrom: string; notificationRef: string; sourceUrl: string; summary: string; keyRules: Record<string, string | number> }>;
    pendingProposals: Array<{ proposalId: string; domain: string; notificationRef: string; effectiveFrom: string; diffs: Array<{ key: string; oldVal: string | number | null; newVal: string | number }> }>;
  } | null>(null);
  const [ruleBusy, setRuleBusy] = useState(false);
  const [ruleMsg, setRuleMsg] = useState<string | null>(null);
  const [auditResp, setAuditResp] = useState<{
    valid: boolean;
    checkedCount: number;
    brokenAtSeq?: number;
    entries: Array<{ seq: number; timestamp: string; action: string; resourceType: string; summary: string; hash: string }>;
  } | null>(null);
  const [auditBusy, setAuditBusy] = useState(false);
  const [auditErr, setAuditErr] = useState<string | null>(null);

  const { receivables, payables } = useMemo(() => {
    if (trialBalance.length > 0) {
      let rec = 0;
      let pay = 0;
      for (const row of trialBalance) {
        const sub = (row.subGroup || "").toLowerCase();
        const gl = row.glCode || "";
        const net = Number(row.netBalance || 0);
        if (sub.includes("debtor") || gl.startsWith("1101") || gl.startsWith("1102")) {
          if (net > 0) rec += net;
          else pay += Math.abs(net);
        } else if (sub.includes("creditor") || gl.startsWith("2001") || gl.startsWith("2002")) {
          if (net < 0) pay += Math.abs(net);
          else rec += net;
        }
      }
      return { receivables: Number(rec.toFixed(2)), payables: Number(pay.toFixed(2)) };
    }
    return {
      receivables: vouchers.filter((v) => v.voucher_type === "SALES" && (!v.status || v.status === "POSTED")).reduce((s, v) => s + Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)), 0),
      payables: vouchers.filter((v) => (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") && (!v.status || v.status === "POSTED")).reduce((s, v) => s + Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)), 0),
    };
  }, [trialBalance, vouchers]);
  const inventoryVal = useMemo(
    () =>
      typeof inventoryValuation === "number"
        ? inventoryValuation
        : items.reduce((s, it) => s + Math.max(0, Number(it.qty_on_hand || 0) * Number(it.avg_cost || 0)), 0),
    [inventoryValuation, items]
  );

  const wc = useMemo(
    () =>
      optimizeWorkingCapital({
        annualRevenue: Math.max(revenue, 0),
        annualCogsOrExpenses: Math.max(expenses, 0),
        receivables,
        payables,
        inventoryValue: inventoryVal,
      }),
    [revenue, expenses, receivables, payables, inventoryVal]
  );

  const forecast = useMemo(() => {
    const posted = vouchers.filter((v) => !v.status || v.status === "POSTED");
    const hasBankCashFlow = posted.some((v) => v.voucher_type === "RECEIPT" || v.voucher_type === "PAYMENT");
    const byMonth = new Map<string, { inflow: number; outflow: number }>();
    for (const v of posted) {
      const m = String(v.posting_date || "").slice(0, 7);
      if (!/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(m)) continue;
      const amt = Math.abs(Number(v.total_amount || 0));
      const cur = byMonth.get(m) ?? { inflow: 0, outflow: 0 };
      if (hasBankCashFlow) {
        if (v.voucher_type === "RECEIPT") cur.inflow += amt;
        else if (v.voucher_type === "PAYMENT") cur.outflow += amt;
      } else {
        if (v.voucher_type === "SALES") cur.inflow += amt;
        else if (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") cur.outflow += amt;
      }
      byMonth.set(m, cur);
    }
    const history = Array.from(byMonth.entries()).map(([month, x]) => ({ month, inflow: x.inflow, outflow: x.outflow }));
    return computePredictiveCashFlowForecast({ openingCash: cashClosing, history });
  }, [vouchers, cashClosing]);

  const redFlags = useMemo(
    () =>
      scanTaxAuditRedFlags(
        vouchers.map((v) => ({
          id: v.id,
          voucher_number: v.voucher_number,
          voucher_type: v.voucher_type,
          posting_date: v.posting_date,
          party_name: v.party_name,
          supplier_invoice_no: v.supplier_invoice_no,
          total_amount: v.total_amount,
          narration: v.narration,
          status: v.status,
        }))
      ),
    [vouchers]
  );

  const benford = useMemo(
    () => runBenfordFirstDigitAudit(vouchers.filter((v) => !v.status || v.status === "POSTED").map((v) => Number(v.total_amount || 0))),
    [vouchers]
  );

  const outliers = useMemo(
    () =>
      detectZScoreOutliers(
        vouchers
          .filter((v) => !v.status || v.status === "POSTED")
          .map((v) => ({ id: v.id, label: `${v.voucher_type} ${v.voucher_number} (${v.party_name || "—"})`, amount: Math.abs(Number(v.total_amount || 0)) }))
      ),
    [vouchers]
  );

  const fxReval = useMemo(
    () =>
      computeForexRevaluation({
        closingRates: {
          USD: Number(usdSpot) > 0 ? Number(usdSpot) : 0,
          EUR: Number(eurSpot) > 0 ? Number(eurSpot) : 0,
        },
        items: vouchers
          .filter((v) => {
            if (v.status && v.status !== "POSTED") return false;
            if (!v.currency_code || v.currency_code === "INR") return false;
            const rate = Number(v.exchange_rate || 0);
            return Number.isFinite(rate) && rate > 0;
          })
          .map((v) => {
            const bookedRate = Number(v.exchange_rate);
            return {
              voucherId: v.id,
              voucherNo: v.voucher_number,
              partyName: v.party_name || "Overseas Party",
              side: v.voucher_type === "SALES" ? ("RECEIVABLE_AR" as const) : ("PAYABLE_AP" as const),
              currency: v.currency_code || "USD",
              foreignAmount:
                Number(v.forex_amount || 0) > 0
                  ? Math.abs(Number(v.forex_amount))
                  : Math.abs(Number(v.total_amount || 0)) / bookedRate,
              bookedRateInr: bookedRate,
            };
          }),
      }),
    [vouchers, usdSpot, eurSpot]
  );

  const itemById = useMemo(() => new Map(items.map((it) => [it.id, it])), [items]);
  const voucherById = useMemo(() => new Map(vouchers.map((v) => [v.id, v])), [vouchers]);
  const movementsByItem = useMemo(() => {
    const map = new Map<string, typeof movements>();
    for (const m of movements) {
      const arr = map.get(m.item_id);
      if (arr) arr.push(m);
      else map.set(m.item_id, [m]);
    }
    return map;
  }, [movements]);

  const itemValComparisons = useMemo(() => {
    return items.slice(0, 30).map((it) => {
      const mvs = (movementsByItem.get(it.id) || []).map((m) => ({
        date: String(m.movement_date || ""),
        direction: m.movement_type === "INWARD" ? ("IN" as const) : ("OUT" as const),
        qty: Number(m.qty || 0),
        unitCost: Number(m.unit_cost || it.avg_cost || 0),
      }));
      return { item: it, cmp: compareInventoryValuationMethods(mvs) };
    });
  }, [items, movementsByItem]);

  const gstMonitor = useMemo(() => runGstComplianceMonitor({ vouchers }), [vouchers]);
  const unifiedAlerts = useMemo(
    () =>
      buildUnifiedErpAlerts({
        vouchers,
        pendingRuleProposals: ruleState?.pendingProposals.length ?? 0,
      }),
    [vouchers, ruleState]
  );
  const stockPartyCross = useMemo(() => {
    const moveRows = movements.map((m) => {
      const it = itemById.get(m.item_id);
      const vch = m.voucher_id ? voucherById.get(m.voucher_id) : undefined;
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(m.item_id || ""));
      return {
        itemId: m.item_id,
        itemName: it?.name || m.item_name || (isUuid ? `Item #${String(m.item_id).slice(0, 8)}` : m.item_id),
        unit: m.unit_code || it?.unit || "PCS",
        partyName: vch?.party_name || m.party_name || "Stock Adjustment / Walk-in",
        direction: m.movement_type === "INWARD" ? ("IN" as const) : ("OUT" as const),
        qty: Number(m.qty || 0),
        value: Number(m.qty || 0) * Number(m.unit_cost || it?.avg_cost || 0),
        date: String(m.movement_date || ""),
        voucherId: m.voucher_id || undefined,
      };
    });
    return buildPartyAndStockCrossAnalysis(moveRows);
  }, [movements, itemById, voucherById]);
  const stockVelocity = useMemo(() => {
    return classifyStockMovementVelocity({
      items: items.map((it) => {
        const itemMoves = movementsByItem.get(it.id) || [];
        let outwardQtyPeriod = 0;
        let lastSaleDate: string | null = null;
        for (const m of itemMoves) {
          if (m.movement_type !== "OUTWARD") continue;
          outwardQtyPeriod += Number(m.qty || 0);
          const d = String(m.movement_date || "");
          if (d && (!lastSaleDate || d > lastSaleDate)) lastSaleDate = d;
        }
        return {
          id: it.id, sku: it.sku, name: it.name,
          qtyOnHand: Number(it.qty_on_hand || 0),
          avgCost: Number(it.avg_cost || 0),
          outwardQtyPeriod,
          lastSaleDate,
        };
      }),
    });
  }, [items, movementsByItem]);
  const gstRefundEst = useMemo(() => {
    const posted = vouchers.filter((v) => !v.status || v.status === "POSTED");
    const totSales = Math.max(
      0,
      posted.filter((v) => v.voucher_type === "SALES").reduce((s, v) => s + Math.abs(Number(v.taxable_amount || 0)), 0) -
        posted.filter((v) => v.voucher_type === "CREDIT_NOTE").reduce((s, v) => s + Math.abs(Number(v.taxable_amount || 0)), 0)
    );
    const expSales = posted.filter((v) => v.voucher_type === "SALES" && /export|sez/i.test(`${v.gst_return_section || ""} ${v.voucher_sub_type || ""}`)).reduce((s, v) => s + Math.abs(Number(v.taxable_amount || 0)), 0);
    const netItc = posted.filter((v) => (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") && v.is_eligible_for_itc !== false).reduce((s, v) => s + Math.abs(Number(v.gst_amount || 0)), 0);
    return computeGstRefundEligibility({
      adjustedTotalTurnover: totSales,
      exportZeroRatedTurnover: expSales,
      invertedRatedTurnover: 0,
      netItcInputsAndServices: netItc,
      netItcInputsOnly: netItc,
      taxPayableOnInvertedSupply: 0,
    });
  }, [vouchers]);
  const gstComparison = useMemo(
    () =>
      buildGstMonthlyComparisonSheet({
        vouchers,
        portalMonths: portalCsvText.trim() ? parsePortalComparisonCsv(portalCsvText) : [],
      }),
    [vouchers, portalCsvText]
  );

  const notePreview = useMemo(
    () =>
      buildCreditOrDebitNote({
        reason: noteReason,
        taxableValue: Number(noteTaxable) || 0,
        gstRate: Number(noteGstRate) || 0,
        isInterState: noteInterState,
        partyLedgerId: "",
        baseLedgerId: "",
        partyName: notePartyName,
        accounts,
      }),
    [noteReason, noteTaxable, noteGstRate, noteInterState, notePartyName, accounts]
  );

  const ratioSuite = useMemo(() => {
    const hasTb = trialBalance.length > 0;
    const postedVchs = vouchers.filter((v) => !v.status || v.status === "POSTED");
    const directExp = hasTb
      ? Math.max(
          0,
          trialBalance
            .filter(
              (r) =>
                r.accountGroup === "EXPENSE" &&
                /purchase|direct\s*exp|direct\s*cost|cogs|raw\s*material|freight|customs|clearing|wages|manufacturing/i.test(
                  `${r.subGroup} ${r.name}`
                )
            )
            .reduce((s, r) => s + (Number(r.totalDebit || 0) - Number(r.totalCredit || 0)), 0)
        )
      : postedVchs
          .filter((v) => v.voucher_type === "PURCHASE")
          .reduce((s, v) => s + Math.abs(Number(v.taxable_amount || v.total_amount || 0)), 0);
    const indirectExp = Math.max(0, expenses - directExp);
    const intExp = hasTb
      ? Math.max(
          0,
          trialBalance
            .filter((r) => r.accountGroup === "EXPENSE" && /\binterest\b/i.test(`${r.subGroup} ${r.name}`))
            .reduce((s, r) => s + (Number(r.totalDebit || 0) - Number(r.totalCredit || 0)), 0)
        )
      : postedVchs
          .filter((v) => /\binterest\b/i.test(`${v.voucher_sub_type || ""} ${v.narration || ""}`))
          .reduce((s, v) => s + Math.abs(Number(v.total_amount || 0)), 0);
    const depExp = hasTb
      ? Math.max(
          0,
          trialBalance
            .filter((r) => r.accountGroup === "EXPENSE" && /depreciation|amortiz/i.test(`${r.subGroup} ${r.name}`))
            .reduce((s, r) => s + (Number(r.totalDebit || 0) - Number(r.totalCredit || 0)), 0)
        )
      : postedVchs
          .filter((v) => /depreciation/i.test(`${v.voucher_sub_type || ""} ${v.narration || ""}`))
          .reduce((s, v) => s + Math.abs(Number(v.total_amount || 0)), 0);
    const totalDebt = hasTb
      ? trialBalance
          .filter(
            (r) =>
              r.accountGroup === "LIABILITY" &&
              /loan|borrowing|overdraft|\bod\b|\bocc\b|secured|unsecured/i.test(`${r.subGroup} ${r.name}`)
          )
          .reduce((s, r) => s + Math.max(0, -Number(r.netBalance || 0)), 0)
      : accounts
          .filter((a) => /loan|borrowing/i.test(`${a.sub_group || ""} ${a.name || ""}`))
          .reduce((s, a) => s + Math.abs(Number(a.opening_balance || 0)), 0);
    const tbBaseEquity = hasTb
      ? trialBalance
          .filter(
            (r) =>
              r.accountGroup === "EQUITY" ||
              (r.accountGroup === "LIABILITY" && /capital|reserve|surplus/i.test(`${r.subGroup} ${r.name}`))
          )
          .reduce((s, r) => s + -Number(r.netBalance || 0), 0) + (revenue - expenses)
      : accounts
          .filter((a) => /capital|equity|reserve/i.test(`${a.account_group || ""} ${a.sub_group || ""}`))
          .reduce((s, a) => s + Math.abs(Number(a.opening_balance || 0)), 0);
    const equity = hasTb
      ? tbBaseEquity
      : tbBaseEquity !== 0
        ? tbBaseEquity
        : revenue - expenses;
    const currentAssets = Math.max(0, cashClosing + receivables + inventoryVal);
    const currentLiabilities = Math.max(0, payables);
    const tbAssets = hasTb
      ? trialBalance
          .filter((r) => r.accountGroup === "ASSET")
          .reduce((s, r) => s + Number(r.netBalance || 0), 0)
      : 0;
    const totalAssets = Math.max(currentAssets, tbAssets, Math.max(0, equity) + totalDebt + currentLiabilities);
    return computeComprehensiveRatioAnalysis({
      revenue: Math.max(0, revenue),
      directExpenses: directExp,
      indirectExpenses: indirectExp,
      interestExpense: intExp,
      depreciation: depExp,
      closingStock: inventoryVal,
      currentAssets,
      cashAndBank: Math.max(0, cashClosing),
      receivables,
      payables,
      currentLiabilities,
      totalDebt,
      equity,
      totalAssets,
      operatingCashFlow: revenue - expenses + depExp,
    });
  }, [trialBalance, vouchers, accounts, revenue, expenses, cashClosing, receivables, payables, inventoryVal]);

  const [currentFyStartYear] = useState(() => {
    const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
    return ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  });

  const advanceTaxRes = useMemo(
    () =>
      computeAdvanceTaxSchedule({
        constitution: taxConst,
        fyStartYear: currentFyStartYear,
        estimatedTaxableIncome: Math.max(0, revenue - expenses),
        tdsTcsCredit: Math.max(0, Number(tdsCreditPaid) || 0),
        paidQ1Jun: Math.max(0, Number(advPaidQ1) || 0),
        paidQ2Sep: Math.max(0, Number(advPaidQ2) || 0),
        paidQ3Dec: Math.max(0, Number(advPaidQ3) || 0),
        paidQ4Mar: Math.max(0, Number(advPaidQ4) || 0),
      }),
    [taxConst, currentFyStartYear, revenue, expenses, tdsCreditPaid, advPaidQ1, advPaidQ2, advPaidQ3, advPaidQ4]
  );

  async function loadTdsDrafts(m: string) {
    setTdsBusy(true);
    setTdsMsg(null);
    try {
      const res = await fetch(`/api/accounting/tds-challan-confirm?tenantId=${encodeURIComponent(tenantId)}&month=${encodeURIComponent(m)}`, { cache: "no-store" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Failed to load TDS drafts");
      const list = Array.isArray(j.drafts) ? j.drafts : [];
      setTdsDrafts(list);
      setTdsSelected(new Set(list.map((d: { voucherId: string }) => d.voucherId)));
    } catch (err) {
      setTdsMsg(err instanceof Error ? err.message : "Error loading TDS drafts");
    } finally {
      setTdsBusy(false);
    }
  }

  async function confirmTdsChallan(sectionCode: string) {
    const picked = tdsDrafts.filter((d) => d.sectionCode === sectionCode && tdsSelected.has(d.voucherId));
    if (picked.length === 0) return;
    if (new Set(picked.map((p) => p.entityId)).size > 1) {
      setTdsMsg("Select TDS entries from one company/subsidiary at a time before confirming a challan.");
      return;
    }
    setTdsBusy(true);
    setTdsMsg(null);
    try {
      const res = await fetch("/api/accounting/tds-challan-confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: picked[0].entityId,
          month: tdsMonth,
          sectionCode,
          bsrCode: tdsBsr.trim(),
          challanSerialNo: tdsChallanNo.trim(),
          challanDate: tdsChallanDate,
          items: picked.map((p) => ({
            voucherId: p.voucherId, partyName: p.partyName, pan: p.pan,
            baseAmount: p.baseAmount, tdsRatePct: p.tdsRatePct, tdsAmount: p.tdsAmount,
          })),
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof j.error === "string" ? j.error : "Confirm failed (check 7-digit BSR & Challan No)");
      const postedIds = new Set(picked.map((p) => p.voucherId));
      setTdsDrafts((prev) => prev.filter((d) => !postedIds.has(d.voucherId)));
      setTdsSelected((prev) => {
        const next = new Set(prev);
        for (const id of postedIds) next.delete(id);
        return next;
      });
      setTdsMsg(`Confirmed ${sectionCode} Challan ${tdsChallanNo} & posted ${j.postedCount} party ledger entries ✓`);
    } catch (err) {
      setTdsMsg(err instanceof Error ? err.message : "Confirm error");
    } finally {
      setTdsBusy(false);
    }
  }

  async function loadRules() {
    setRuleBusy(true);
    setRuleMsg(null);
    try {
      const res = await fetch(`/api/accounting/regulatory-sync?tenantId=${encodeURIComponent(tenantId)}`, { cache: "no-store" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Failed to load rules");
      setRuleState({
        bundleHash: String(j.bundleHash || ""),
        lastSyncedAt: j.lastSyncedAt ?? null,
        packs: Array.isArray(j.packs) ? j.packs : [],
        pendingProposals: Array.isArray(j.pendingProposals) ? j.pendingProposals : [],
      });
    } catch (err) {
      setRuleMsg(err instanceof Error ? err.message : "Load error");
    } finally {
      setRuleBusy(false);
    }
  }

  async function decideProposal(proposalId: string, action: "approve" | "reject") {
    setRuleBusy(true);
    setRuleMsg(null);
    try {
      const res = await fetch("/api/accounting/regulatory-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, action, proposalId }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Action failed");
      setRuleMsg(action === "approve" ? "Approved & applied to active rule pack ✓" : "Proposal rejected — active rules untouched.");
      await loadRules();
    } catch (err) {
      setRuleMsg(err instanceof Error ? err.message : "Decision error");
    } finally {
      setRuleBusy(false);
    }
  }

  async function verifyAuditTrail() {
    setAuditBusy(true);
    setAuditErr(null);
    try {
      const res = await fetch(`/api/accounting/audit-log?tenantId=${encodeURIComponent(tenantId)}`, { cache: "no-store" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Failed to load audit log");
      setAuditResp({
        valid: Boolean(j.integrity?.valid),
        checkedCount: Number(j.integrity?.checkedCount || 0),
        brokenAtSeq: j.integrity?.brokenAtSeq,
        entries: Array.isArray(j.entries) ? j.entries : [],
      });
    } catch (err) {
      setAuditErr(err instanceof Error ? err.message : "Audit check failed");
    } finally {
      setAuditBusy(false);
    }
  }

  return (
    <div className="space-y-4 text-xs">
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Activity className="h-4 w-4 text-[#4c3cce]" /> Executive Analytics, Forensic Audit &amp; Working Capital Command Center
          </h2>
          <p className="text-[11px] text-slate-500">
            Live AI Cash Flow Forecast • CCC Optimizer • Form 3CD Red Flags • Benford&apos;s Law • Ind AS 21 Forex Reval • FIFO/LIFO/WA • SHA-256 Audit Chain
          </p>
        </div>
        <div className="flex flex-wrap gap-1 bg-slate-100 p-1 rounded-lg">
          {(
            [
              ["overview", "Forecast & CCC"],
              ["settlement", "Group Balances & Settle"],
              ["a2z", "A-Z Reports & 3CD"],
              ["alerts", `Alerts Hub (${unifiedAlerts.totalCount})`],
              ["stockparty", "Stock×Party & Refund"],
              ["ratios", "Ratio Analysis (25+)"],
              ["advtax", "Advance Tax (234B/C)"],
              ["tdschallan", "TDS Challan Confirm"],
              ["rulesync", "Rule Updates"],
              ["gstcompliance", `GST Alerts (${gstMonitor.alerts.length})`],
              ["itccompare", "ITC / Liability Sheet"],
              ["notes", "CN / DN Workbench"],
              ["redflags", `Red Flags (${redFlags.flags.length})`],
              ["benford", "Benford & Outliers"],
              ["forex", "Forex Reval"],
              ["inventory", "FIFO / LIFO / WA"],
              ["auditlog", "SHA-256 Edit Log"],
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setSubTab(id);
                if (id === "auditlog" && !auditResp) void verifyAuditTrail();
                if (id === "tdschallan" && tdsDrafts.length === 0) void loadTdsDrafts(tdsMonth);
                if (id === "rulesync" && !ruleState) void loadRules();
                if (id === "settlement" && !groupCoData) void loadGroupOfCompany();
              }}
              className={`rounded-md px-2.5 py-1.5 font-semibold transition ${
                subTab === id ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {subTab === "settlement" && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Group of Company Cross-Entity Receivables &amp; Payables Consolidation</h3>
                <p className="text-[11px] text-slate-500">
                  Link parties with different PANs across all linked subsidiaries under one Group Name (e.g. &quot;Alpha Group&quot;) to view total Receivables (Dr) vs Payables (Cr) company-wise.
                </p>
              </div>
              <button type="button" onClick={() => void loadGroupOfCompany()} className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]">
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </button>
            </div>
            <div className="flex flex-wrap gap-2 items-center">
              <input
                list="group-party-list"
                value={tagLedgerName}
                onChange={(e) => setTagLedgerName(e.target.value)}
                placeholder="Party / Ledger Name (e.g. Alpha Demo Traders)"
                className="flex-1 min-w-[200px] rounded-lg border border-slate-300 px-3 py-1.5"
              />
              <datalist id="group-party-list">
                {(groupCoData?.availablePartyLedgers ?? []).map((p) => (
                  <option key={p.accountId} value={p.name}>{p.companyCode}</option>
                ))}
              </datalist>
              <input
                value={tagGroupName}
                onChange={(e) => setTagGroupName(e.target.value)}
                placeholder="Group of Company Name (e.g. Alpha Group)"
                className="flex-1 min-w-[200px] rounded-lg border border-slate-300 px-3 py-1.5"
              />
              <button type="button" onClick={() => void saveGroupOfCompanyTag()} className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-bold text-white">
                Assign Group
              </button>
            </div>
            {groupMsg && (
              <div className={`text-[11px] font-semibold ${/fail|error/i.test(groupMsg) ? "text-rose-700" : "text-emerald-700"}`}>
                {groupMsg}
              </div>
            )}
            {(groupCoData?.groups ?? []).length === 0 ? (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-center text-slate-500">
                No Group of Company tags yet. Assign any party ledger above (e.g., &quot;Alpha Demo Exports&quot; &amp; &quot;Alpha Demo Pvt Ltd&quot; → &quot;Alpha Group&quot;) to see combined Receivables / Payables across all subsidiaries.
              </div>
            ) : (
              <div className="space-y-3">
                {groupCoData!.groups.map((g) => (
                  <div key={g.groupName} className="rounded-xl border border-indigo-200 overflow-hidden">
                    <div className="px-3 py-2 bg-indigo-50 flex flex-wrap justify-between items-center gap-2 font-bold">
                      <span className="text-indigo-950">{g.groupName} ({g.companyCount} companies)</span>
                      <span className="font-mono text-[11px] flex gap-3">
                        <span className="text-sky-800">Lena (Dr): ₹{fmt(g.totalLenaDr)}</span>
                        <span className="text-rose-800">Dena (Cr): ₹{fmt(g.totalDenaCr)}</span>
                        <span className={g.netBalance >= 0 ? "text-emerald-800" : "text-rose-900"}>
                          Net: ₹{fmt(Math.abs(g.netBalance))} {g.netBalance >= 0 ? "Lena (Dr)" : "Dena (Cr)"}
                        </span>
                      </span>
                    </div>
                    <table className="w-full text-[11px] font-mono">
                      <thead className="bg-slate-50 text-slate-600 border-b"><tr><th className="px-3 py-1 text-left font-sans">Company</th><th className="px-3 py-1 text-left font-sans">Ledger</th><th className="px-3 py-1 text-right">Lena (Dr)</th><th className="px-3 py-1 text-right">Dena (Cr)</th></tr></thead>
                      <tbody className="divide-y divide-slate-100">
                        {g.entries.map((en) => (
                          <tr
                            key={en.accountId}
                            onClick={() => setDrillTarget({ sourceReport: g.groupName, title: `${en.companyCode} — ${en.ledgerName}`, mode: "ACCOUNT", accountId: en.accountId, accountName: en.ledgerName, entityIds: en.entityId && en.entityId !== "ALL" ? [en.entityId] : [] })}
                            className="hover:bg-indigo-50/70 cursor-pointer"
                          >
                            <td className="px-3 py-1 font-sans font-semibold">{en.companyCode} — {en.companyName}</td>
                            <td className="px-3 py-1 font-sans underline decoration-indigo-300 underline-offset-2">{en.ledgerName}</td>
                            <td className="px-3 py-1 text-right text-sky-800">{en.lenaDr > 0 ? `₹${fmt(en.lenaDr)}` : "—"}</td>
                            <td className="px-3 py-1 text-right text-rose-800">{en.denaCr > 0 ? `₹${fmt(en.denaCr)}` : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Balance Reduction Workflow (Entry-First — Never Silent Erase)</h3>
              <p className="text-[11px] text-slate-500">
                Advisory Queue showing exact Bank Payment / Receipt / Opening Recon entry required to reduce each balance cleanly. Payables: ₹{fmt(settlementAdvisor.totalPayablesToClear)} • Receivables: ₹{fmt(settlementAdvisor.totalReceivablesToCollect)} • Opening Diff: ₹{fmt(settlementAdvisor.totalOpeningMismatch)}
              </p>
            </div>
            <div className="overflow-x-auto rounded-lg border border-slate-200 max-h-96">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-100 border-b text-slate-700 sticky top-0">
                  <tr>
                    <th className="px-2.5 py-1.5 text-left">Priority</th>
                    <th className="px-2.5 py-1.5 text-left">Party / Account</th>
                    <th className="px-2.5 py-1.5 text-right">Open Amt</th>
                    <th className="px-2.5 py-1.5 text-left">Recommended Entry (Dr / Cr)</th>
                    <th className="px-2.5 py-1.5 text-left">Rule &amp; Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {settlementAdvisor.recommendations.map((rec) => (
                    <tr
                      key={rec.id}
                      onClick={() => setDrillTarget({ sourceReport: "Settlement Advisor", title: rec.partyOrAccount, mode: rec.category === "OPENING_BALANCE_RECON" ? "ALL" : "ACCOUNT", accountName: rec.partyOrAccount, entityIds: rec.entityId && rec.entityId !== "ALL" ? [rec.entityId] : [] })}
                      className="hover:bg-indigo-50/60 cursor-pointer"
                    >
                      <td className="px-2.5 py-1.5">
                        <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${rec.priority === "CRITICAL" ? "bg-rose-100 text-rose-800" : rec.priority === "HIGH" ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700"}`}>
                          {rec.priority}
                        </span>
                      </td>
                      <td className="px-2.5 py-1.5 font-semibold">{rec.partyOrAccount}{rec.daysOpen > 0 ? ` (${rec.daysOpen}d)` : ""}</td>
                      <td className="px-2.5 py-1.5 text-right font-mono font-bold">₹{fmt(rec.openBalanceInr)} {rec.side}</td>
                      <td className="px-2.5 py-1.5 font-mono text-[10px]">
                        <span className="font-bold text-[#4c3cce]">{rec.recommendedVoucherType}:</span> Dr {rec.debitLeg} / Cr {rec.creditLeg}
                      </td>
                      <td className="px-2.5 py-1.5 text-slate-600">{rec.ruleRef} — {rec.explanation}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === "overview" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => setDrillTarget({ sourceReport: "Executive Analytics", title: "All Working Capital & Cash Ledgers", mode: "CASH_FLOW" })}
              className="rounded-xl border border-indigo-200 bg-indigo-50/70 hover:border-[#4c3cce] p-3.5 text-left cursor-pointer"
            >
              <div className="text-[10px] font-bold uppercase text-[#4c3cce]">Cash Conversion Cycle ↗</div>
              <div className="text-xl font-extrabold font-mono text-[#4c3cce] mt-1">{wc.cashConversionCycleDays}d</div>
              <div className="text-[10px] text-slate-600">DIO {wc.dioDays}d + DSO {wc.dsoDays}d − DPO {wc.dpoDays}d</div>
            </button>
            <button
              type="button"
              onClick={() => setDrillTarget({ sourceReport: "Executive Analytics", title: "Sundry Debtors (Receivables)", mode: "GROUP", groupName: "Sundry Debtors" })}
              className="rounded-xl border border-emerald-200 bg-emerald-50/70 hover:border-emerald-400 p-3.5 text-left cursor-pointer"
            >
              <div className="text-[10px] font-bold uppercase text-emerald-700">Cash Unlockable ↗</div>
              <div className="text-xl font-extrabold font-mono text-emerald-800 mt-1">₹{fmt(wc.trappedCashTotal)}</div>
              <div className="text-[10px] text-slate-600">Click to drill Debtors → Month → Voucher</div>
            </button>
            <button
              type="button"
              onClick={() => setDrillTarget({ sourceReport: "Executive Analytics", title: "Cash & Bank Inflow / Outflow", mode: "CASH_FLOW" })}
              className="rounded-xl border border-slate-200 bg-white hover:border-[#4c3cce] p-3.5 text-left cursor-pointer"
            >
              <div className="text-[10px] font-bold uppercase text-slate-500">Avg Monthly In / Out ↗</div>
              <div className="text-sm font-extrabold font-mono text-slate-900 mt-1">₹{fmt(forecast.avgMonthlyInflow)} / ₹{fmt(forecast.avgMonthlyOutflow)}</div>
              <div className="text-[10px] text-slate-500">Burn: ₹{fmt(forecast.burnRateMonthly)}/mo</div>
            </button>
            <button
              type="button"
              onClick={() => setDrillTarget({ sourceReport: "Executive Analytics", title: "All Vouchers (Audit Scope)", mode: "ALL" })}
              className="rounded-xl border border-amber-200 bg-amber-50/70 hover:border-amber-400 p-3.5 text-left cursor-pointer"
            >
              <div className="text-[10px] font-bold uppercase text-amber-800">Audit Red Flags ↗</div>
              <div className="text-xl font-extrabold font-mono text-amber-900 mt-1">{redFlags.criticalCount} Critical / {redFlags.highCount} High</div>
              <div className="text-[10px] text-slate-600">Exposure: ₹{fmt(redFlags.totalExposureInr)}</div>
            </button>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
            <h3 className="font-bold text-slate-900 flex items-center gap-1.5"><TrendingUp className="h-4 w-4 text-[#4c3cce]" /> Predictive Cash Flow Forecast (30d / 60d / 90d / 6 Months)</h3>
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-[11px] font-mono">
                <thead className="bg-slate-50 border-b text-slate-600">
                  <tr>
                    <th className="px-3 py-2 text-left">Horizon</th>
                    <th className="px-3 py-2 text-right">Proj Inflow</th>
                    <th className="px-3 py-2 text-right">Proj Outflow</th>
                    <th className="px-3 py-2 text-right">Base Closing</th>
                    <th className="px-3 py-2 text-right">Optimistic</th>
                    <th className="px-3 py-2 text-right">Conservative</th>
                    <th className="px-3 py-2 text-center">Risk</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {forecast.periods.map((p) => (
                    <tr key={p.horizonLabel}>
                      <td className="px-3 py-1.5 font-sans font-semibold">{p.horizonLabel}</td>
                      <td className="px-3 py-1.5 text-right text-emerald-700">₹{fmt(p.projectedInflow)}</td>
                      <td className="px-3 py-1.5 text-right text-rose-700">₹{fmt(p.projectedOutflow)}</td>
                      <td className="px-3 py-1.5 text-right font-bold">₹{fmt(p.closingCashBase)}</td>
                      <td className="px-3 py-1.5 text-right text-emerald-700">₹{fmt(p.closingCashOptimistic)}</td>
                      <td className="px-3 py-1.5 text-right text-amber-800">₹{fmt(p.closingCashConservative)}</td>
                      <td className="px-3 py-1.5 text-center font-sans">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${p.riskLevel === "HEALTHY" ? "bg-emerald-100 text-emerald-800" : p.riskLevel === "WATCH" ? "bg-amber-100 text-amber-900" : "bg-rose-100 text-rose-800"}`}>
                          {p.riskLevel}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="text-[11px] text-slate-600">{wc.verdict}</div>
          </div>

          {wc.levers.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {wc.levers.map((lv) => (
                <div key={lv.lever} className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm space-y-1">
                  <div className="flex justify-between items-center">
                    <span className="font-bold text-slate-900">{lv.lever}</span>
                    <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[9px] font-bold text-[#4c3cce]">{lv.priority}</span>
                  </div>
                  <div className="font-mono text-sm font-extrabold text-emerald-700">+₹{fmt(lv.cashUnlockedInr)}</div>
                  <div className="text-[10px] text-slate-500">{lv.currentDays}d → {lv.targetDays}d ({lv.action})</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "a2z" && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
            <h3 className="font-bold text-slate-900">A-to-Z ERP Reporting Directory ({A2Z_REPORTS_CATALOG.length} Reports across 7 Domains)</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {A2Z_REPORTS_CATALOG.map((r) => (
                <div key={r.id} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[11px]">
                  <div className="flex justify-between gap-1">
                    <span className="font-mono text-[9px] font-bold text-[#4c3cce]">{r.category}</span>
                    <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold text-emerald-800">{r.frequency}</span>
                  </div>
                  <div className="font-bold text-slate-900 mt-0.5">{r.title}</div>
                  <div className="text-[10px] text-slate-500">{r.lawOrStandard} • {r.drillDownDepth}</div>
                </div>
              ))}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
            <h3 className="font-bold text-slate-900">Form 3CD Clause-by-Clause Coverage Map (Sec 44AB)</h3>
            <div className="overflow-x-auto rounded border border-slate-200">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-50 border-b"><tr><th className="px-2.5 py-1.5 text-left">Clause</th><th className="px-2.5 py-1.5 text-left">Requirement</th><th className="px-2.5 py-1.5 text-left">EasyAccount Source Module</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {FORM_3CD_CLAUSES_SUMMARY.map((c) => (
                  <tr key={c.clause}><td className="px-2.5 py-1 font-mono font-bold text-[#4c3cce]">{c.clause}</td><td className="px-2.5 py-1">{c.title}</td><td className="px-2.5 py-1 text-emerald-700 font-semibold">{c.mappedTo}</td></tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        </div>
      )}

      {subTab === "alerts" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap justify-between items-center gap-2">
            <div>
              <h3 className="font-bold text-slate-900">Unified Legal Notice, GST, TDS &amp; Tax Audit Alerts Hub ({unifiedAlerts.totalCount} total)</h3>
              <p className="text-[11px] text-slate-500">Proactively detects errors that trigger ASMT-10, DRC-01C, Rule 37, TDS 201(1A)/234E, Sec 40A(3), 269SS/T/ST &amp; Sec 43B(h) MSME notices.</p>
            </div>
            <div className="flex flex-wrap gap-1.5 text-[10px] font-bold">
              <span className="rounded bg-rose-100 text-rose-800 px-2 py-0.5">{unifiedAlerts.criticalCount} Critical</span>
              <span className="rounded bg-amber-100 text-amber-900 px-2 py-0.5">{unifiedAlerts.highCount} High</span>
              <span className="rounded bg-violet-100 text-violet-900 px-2 py-0.5">
                {unifiedAlerts.alerts.filter((a) => a.domain === "TDS").length} TDS
              </span>
              <span className="rounded bg-indigo-100 text-indigo-900 px-2 py-0.5">
                {unifiedAlerts.alerts.filter((a) => a.domain === "GST").length} GST
              </span>
            </div>
          </div>
          {unifiedAlerts.alerts.length === 0 ? (
            <div className="rounded border border-emerald-200 bg-emerald-50 p-3 text-emerald-800 font-semibold">Zero active GST, TDS, Form 3CD, Notice or Rule alerts ✓</div>
          ) : (
            <div className="space-y-1.5 max-h-[420px] overflow-y-auto">
              {unifiedAlerts.alerts.slice(0, 120).map((al) => (
                <div key={al.id} className={`rounded-lg border px-3 py-2 text-[11px] ${al.severity === "CRITICAL" ? "border-rose-300 bg-rose-50" : al.severity === "HIGH" ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-slate-50"}`}>
                  <div className="flex flex-wrap justify-between items-center gap-1.5 font-bold text-slate-900">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                        al.domain === "TDS"
                          ? "bg-violet-200 text-violet-950"
                          : al.domain === "GST"
                            ? "bg-indigo-200 text-indigo-950"
                            : al.domain === "INCOME_TAX_3CD"
                              ? "bg-rose-200 text-rose-950"
                              : "bg-slate-200 text-slate-800"
                      }`}>
                        {al.domain}
                      </span>
                      {al.likelyNoticeCode && (
                        <span className="rounded border border-rose-300 bg-white px-1.5 py-0.5 font-mono text-[9px] font-bold text-rose-800">
                          ⚠ {al.likelyNoticeCode}
                        </span>
                      )}
                      <span>{al.title}</span>
                    </div>
                    {al.exposureInr > 0 && <span className="font-mono text-rose-800">₹{fmt(al.exposureInr)}</span>}
                  </div>
                  <div className="text-[10px] text-slate-600 mt-0.5">{al.actionHint}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "stockparty" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px]">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5"><div className="text-[10px] font-bold text-emerald-700">Fast-Moving</div><div className="text-lg font-mono font-extrabold text-emerald-800">{stockVelocity.fastCount}</div></div>
            <div className="rounded-lg border border-sky-200 bg-sky-50 p-2.5"><div className="text-[10px] font-bold text-sky-700">Moderate</div><div className="text-lg font-mono font-extrabold text-sky-800">{stockVelocity.moderateCount}</div></div>
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5"><div className="text-[10px] font-bold text-amber-800">Slow-Moving</div><div className="text-lg font-mono font-extrabold text-amber-900">{stockVelocity.slowCount}</div></div>
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-2.5"><div className="text-[10px] font-bold text-rose-700">Dead Stock</div><div className="text-lg font-mono font-extrabold text-rose-800">{stockVelocity.deadCount}</div></div>
            <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-2.5"><div className="text-[10px] font-bold text-[#4c3cce]">Export Refund (89(4))</div><div className="text-sm font-mono font-extrabold text-[#4c3cce]">₹{fmt(gstRefundEst.rule89_4ExportRefund)}</div></div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-sm max-h-72 overflow-y-auto">
              <div className="font-bold text-slate-900 mb-2">Party-Wise Stock Analysis (Which Party buys/sells what)</div>
              {stockPartyCross.byParty.length === 0 ? <div className="text-slate-400 italic">No party-linked stock movements.</div> : stockPartyCross.byParty.slice(0, 15).map((p) => (
                <div key={p.partyName} className="border-b border-slate-100 py-1.5 text-[11px]">
                  <div className="font-bold text-slate-800">{p.partyName} <span className="font-mono text-[10px] text-slate-500">(Buy ₹{fmt(p.totalPurchaseValue)} / Sell ₹{fmt(p.totalSaleValue)})</span></div>
                  <div className="text-[10px] text-slate-600">{p.items.slice(0, 5).map((i) => `${i.itemName}: ${i.totalQty} ${i.unit} (${i.direction === "IN" ? "Pur" : "Sale"})`).join(" • ")}</div>
                </div>
              ))}
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-sm max-h-72 overflow-y-auto">
              <div className="font-bold text-slate-900 mb-2">Stock-Wise Party Analysis (Buyers &amp; Suppliers per Item)</div>
              {stockPartyCross.byStock.length === 0 ? <div className="text-slate-400 italic">No stock-linked party movements.</div> : stockPartyCross.byStock.slice(0, 15).map((s) => (
                <div key={s.itemId} className="border-b border-slate-100 py-1.5 text-[11px]">
                  <div className="font-bold text-slate-800">{s.itemName}</div>
                  <div className="text-[10px] text-emerald-700">Suppliers: {s.suppliers.slice(0, 3).map((x) => `${x.partyName} (${x.sharePct}%)`).join(", ") || "—"}</div>
                  <div className="text-[10px] text-sky-700">Buyers: {s.buyers.slice(0, 3).map((x) => `${x.partyName} (${x.sharePct}%)`).join(", ") || "—"}</div>
                </div>
              ))}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-sm overflow-x-auto">
            <div className="font-bold text-slate-900 mb-2">Stock Movement Velocity — Fast / Moderate / Slow / Dead Stock</div>
            <table className="w-full text-[11px] font-mono">
              <thead className="bg-slate-50 border-b"><tr><th className="py-1 px-2 text-left">SKU / Item</th><th className="py-1 px-2 text-right">Closing Qty</th><th className="py-1 px-2 text-right">Outward Period</th><th className="py-1 px-2 text-right">Turnover</th><th className="py-1 px-2 text-center">Velocity</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {stockVelocity.rows.slice(0, 20).map((r) => (
                  <tr key={r.itemId}>
                    <td className="py-1 px-2 font-sans font-semibold">{r.sku} — {r.name}</td>
                    <td className="py-1 px-2 text-right">{r.closingQty}</td>
                    <td className="py-1 px-2 text-right">{r.outwardQtyPeriod}</td>
                    <td className="py-1 px-2 text-right">{r.turnoverRatio}x</td>
                    <td className="py-1 px-2 text-center font-sans"><span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${r.band === "FAST_MOVING" ? "bg-emerald-100 text-emerald-800" : r.band === "MODERATE" ? "bg-sky-100 text-sky-800" : r.band === "SLOW_MOVING" ? "bg-amber-100 text-amber-900" : "bg-rose-100 text-rose-800"}`}>{r.band}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === "ratios" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="min-w-0 overflow-hidden rounded-xl border border-emerald-200 bg-emerald-50 p-3"><div className="text-[10px] font-bold uppercase text-emerald-700">Gross Profit</div><div className="text-base xl:text-lg font-extrabold font-mono tabular-nums break-words text-emerald-800">₹{fmt(ratioSuite.grossProfit)}</div></div>
            <div className="min-w-0 overflow-hidden rounded-xl border border-indigo-200 bg-indigo-50 p-3"><div className="text-[10px] font-bold uppercase text-[#4c3cce]">EBITDA</div><div className="text-base xl:text-lg font-extrabold font-mono tabular-nums break-words text-[#4c3cce]">₹{fmt(ratioSuite.ebitda)}</div></div>
            <div className="min-w-0 overflow-hidden rounded-xl border border-sky-200 bg-sky-50 p-3"><div className="text-[10px] font-bold uppercase text-sky-700">EBIT</div><div className="text-base xl:text-lg font-extrabold font-mono tabular-nums break-words text-sky-800">₹{fmt(ratioSuite.ebit)}</div></div>
            <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white p-3"><div className="text-[10px] font-bold uppercase text-slate-500">Net Profit</div><div className="text-base xl:text-lg font-extrabold font-mono tabular-nums break-words text-slate-900">₹{fmt(ratioSuite.netProfit)}</div></div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {ratioSuite.categories.map((cat) => (
              <div key={cat.category} className="bg-white border border-slate-200 rounded-xl overflow-x-auto shadow-sm">
                <div className="px-3.5 py-2 bg-slate-50 border-b font-bold text-slate-900">{cat.category}</div>
                <table className="w-full text-[11px]">
                  <tbody className="divide-y divide-slate-100">
                    {cat.ratios.map((r) => (
                      <tr key={r.name}>
                        <td className="px-3 py-1.5">
                          <div className="font-semibold text-slate-800">{r.name}</div>
                          <div className="text-[9px] text-slate-400">{r.formula} • Ideal: {r.benchmark}</div>
                        </td>
                        <td className="px-3 py-1.5 text-right font-mono font-bold whitespace-nowrap">
                          {r.unit === "₹" ? `₹${fmt(r.value)}` : `${r.value}${r.unit === "x" ? "x" : r.unit === "%" ? "%" : "d"}`}
                        </td>
                        <td className="px-2 py-1.5 text-right w-14">
                          <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${r.health === "GOOD" ? "bg-emerald-100 text-emerald-800" : r.health === "WATCH" ? "bg-amber-100 text-amber-900" : r.health === "RISK" ? "bg-rose-100 text-rose-800" : "bg-slate-100 text-slate-500"}`}>
                            {r.health}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === "advtax" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-bold text-slate-900">Income Tax Advance Tax Calculator (Sec 208–211 • Sec 234B &amp; 234C)</h3>
              <p className="text-[11px] text-slate-500">Est. Taxable Income: <strong>₹{fmt(advanceTaxRes.estimatedTaxableIncome)}</strong> • Gross Tax (incl. Surcharge &amp; 4% Cess): <strong>₹{fmt(advanceTaxRes.grossTaxLiability)}</strong></p>
            </div>
            <select value={taxConst} onChange={(e) => setTaxConst(e.target.value as TaxEntityConstitution)} className="rounded-lg border border-indigo-300 bg-indigo-50/40 px-2.5 py-1.5 font-semibold text-indigo-950">
              <option value="COMPANY_115BAA">Domestic Co. u/s 115BAA (22% + 10% + 4%)</option>
              <option value="COMPANY_25">Domestic Co. (25%)</option>
              <option value="COMPANY_30">Domestic Co. (30%)</option>
              <option value="LLP_FIRM">LLP / Partnership Firm (30%)</option>
              <option value="INDIVIDUAL_NEW_REGIME">Individual / Proprietor (115BAC New)</option>
            </select>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[11px] font-mono">
            <label className="text-slate-600">TDS/TCS Credit ₹<input type="number" value={tdsCreditPaid} onChange={(e) => setTdsCreditPaid(e.target.value)} className="mt-0.5 w-full rounded border px-2 py-1" /></label>
            <label className="text-slate-600">Paid Q1 (Jun) ₹<input type="number" value={advPaidQ1} onChange={(e) => setAdvPaidQ1(e.target.value)} className="mt-0.5 w-full rounded border px-2 py-1" /></label>
            <label className="text-slate-600">Paid Q2 (Sep) ₹<input type="number" value={advPaidQ2} onChange={(e) => setAdvPaidQ2(e.target.value)} className="mt-0.5 w-full rounded border px-2 py-1" /></label>
            <label className="text-slate-600">Paid Q3 (Dec) ₹<input type="number" value={advPaidQ3} onChange={(e) => setAdvPaidQ3(e.target.value)} className="mt-0.5 w-full rounded border px-2 py-1" /></label>
            <label className="text-slate-600">Paid Q4 (Mar) ₹<input type="number" value={advPaidQ4} onChange={(e) => setAdvPaidQ4(e.target.value)} className="mt-0.5 w-full rounded border px-2 py-1" /></label>
          </div>
          <div className="overflow-x-auto rounded border border-slate-200">
          <table className="w-full text-[11px] font-mono">
            <thead className="bg-slate-100 border-b text-slate-700">
              <tr><th className="px-2.5 py-1.5 text-left">Installment</th><th className="px-2.5 py-1.5 text-left">Due Date</th><th className="px-2.5 py-1.5 text-right">Cum. Req ₹</th><th className="px-2.5 py-1.5 text-right">Paid Cum. ₹</th><th className="px-2.5 py-1.5 text-right">Shortfall ₹</th><th className="px-2.5 py-1.5 text-right">Sec 234C Int. ₹</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {advanceTaxRes.installments.map((inst) => (
                <tr key={inst.label}>
                  <td className="px-2.5 py-1 font-sans font-semibold">{inst.label}</td>
                  <td className="px-2.5 py-1 whitespace-nowrap">{formatDateDdMmYy(inst.dueDate)}</td>
                  <td className="px-2.5 py-1 text-right">₹{fmt(inst.cumulativeRequired)}</td>
                  <td className="px-2.5 py-1 text-right text-emerald-700">₹{fmt(inst.paidTillDate)}</td>
                  <td className="px-2.5 py-1 text-right text-rose-700 font-bold">₹{fmt(inst.shortfall)}</td>
                  <td className="px-2.5 py-1 text-right text-amber-800">₹{fmt(inst.sec234cInterest)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          <div className="flex flex-wrap gap-4 text-[11px] font-semibold">
            <span>Net Advance Tax Payable: <strong className="font-mono text-[#4c3cce]">₹{fmt(advanceTaxRes.netAdvanceTaxPayable)}</strong></span>
            <span>Sec 234C Total: <strong className="font-mono text-amber-800">₹{fmt(advanceTaxRes.sec234cTotalInterest)}</strong></span>
            <span className={advanceTaxRes.sec234bApplicable ? "text-rose-700" : "text-emerald-700"}>
              {advanceTaxRes.sec234bApplicable ? `Sec 234B Triggered (<90% paid): Est ₹${fmt(advanceTaxRes.sec234bEstimatedInterest)}` : "Sec 234B Safe ✓"}
            </span>
          </div>
        </div>
      )}

      {subTab === "tdschallan" && (() => {
        const sections = Array.from(new Set(tdsDrafts.map((d) => d.sectionCode)));
        return (
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-bold text-slate-900">TDS Monthly Challan Predictor &amp; BSR Confirmation (26Q / 24Q / 27Q / 27EQ)</h3>
                <p className="text-[11px] text-slate-500">Select month → approve party checkboxes → enter 7-digit BSR Code, Challan # &amp; Date → automatically posts TDS entries into every approved party ledger.</p>
              </div>
              <div className="flex gap-2 items-center">
                <input type="month" value={tdsMonth} onChange={(e) => { setTdsMonth(e.target.value); void loadTdsDrafts(e.target.value); }} className="rounded border px-2 py-1 font-mono" />
                <button type="button" disabled={tdsBusy} onClick={() => void loadTdsDrafts(tdsMonth)} className="rounded bg-[#4c3cce] px-3 py-1 font-semibold text-white">Scan Month</button>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono text-[11px]">
              <input value={tdsBsr} onChange={(e) => setTdsBsr(e.target.value.replace(/\D/g, "").slice(0, 7))} placeholder="BSR Code (7 digits)" className="rounded border px-2.5 py-1.5" />
              <input value={tdsChallanNo} onChange={(e) => setTdsChallanNo(e.target.value)} placeholder="Challan Serial No." className="rounded border px-2.5 py-1.5" />
              <input type="date" value={tdsChallanDate} onChange={(e) => setTdsChallanDate(e.target.value)} className="rounded border px-2.5 py-1.5" />
            </div>
            {tdsMsg && (
              <div className={`rounded border px-3 py-1.5 font-semibold ${/fail|error|select/i.test(tdsMsg) ? "border-rose-200 bg-rose-50 text-rose-800" : "border-indigo-200 bg-indigo-50 text-indigo-900"}`}>
                {tdsMsg}
              </div>
            )}
            {tdsDrafts.length === 0 ? (
              <div className="text-slate-500 italic">No TDS-eligible bills detected for {tdsMonth}.</div>
            ) : (
              <div className="space-y-3">
                {sections.map((sec) => {
                  const rows = tdsDrafts.filter((d) => d.sectionCode === sec);
                  const sumBase = rows.filter((r) => tdsSelected.has(r.voucherId)).reduce((s, r) => s + r.baseAmount, 0);
                  const sumTds = rows.filter((r) => tdsSelected.has(r.voucherId)).reduce((s, r) => s + r.tdsAmount, 0);
                  return (
                    <div key={sec} className="rounded-lg border border-slate-200 overflow-hidden">
                      <div className="bg-slate-50 px-3 py-2 flex flex-wrap justify-between items-center gap-2 border-b">
                        <span className="font-bold text-slate-900">Sec {sec} ({rows[0]?.formType}) — Base ₹{fmt(sumBase)} • TDS ₹{fmt(sumTds)}</span>
                        <button type="button" disabled={tdsBusy || tdsBsr.length !== 7 || !tdsChallanNo.trim() || !tdsChallanDate} onClick={() => void confirmTdsChallan(sec)} className="rounded bg-emerald-700 hover:bg-emerald-800 px-3 py-1 text-[10px] font-bold text-white disabled:opacity-40">
                          Confirm {sec} Challan &amp; Auto-Post Ledgers
                        </button>
                      </div>
                      <div className="overflow-x-auto">
                      <table className="w-full text-[11px] font-mono">
                        <tbody className="divide-y divide-slate-100">
                          {rows.map((r) => (
                            <tr key={r.voucherId}>
                              <td className="px-2.5 py-1 w-8"><input type="checkbox" checked={tdsSelected.has(r.voucherId)} onChange={() => setTdsSelected((prev) => { const n = new Set(prev); if (n.has(r.voucherId)) n.delete(r.voucherId); else n.add(r.voucherId); return n; })} /></td>
                              <td className="px-2 py-1 font-sans font-semibold">{r.partyName}<div className="text-[9px] text-slate-400">{r.voucherNo} • {formatDateDdMmYy(r.postingDate)}</div></td>
                              <td className="px-2 py-1">{r.panValid ? <span className="text-emerald-700 font-bold">{r.pan} ✓</span> : <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[9px] font-bold text-rose-800">NO PAN → 20% (206AA)</span>}</td>
                              <td className="px-2 py-1 text-right">₹{fmt(r.baseAmount)}</td>
                              <td className="px-2 py-1 text-right">{r.tdsRatePct}%</td>
                              <td className="px-2.5 py-1 text-right font-bold text-[#4c3cce]">₹{fmt(r.tdsAmount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })()}

      {subTab === "rulesync" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-bold text-slate-900">Regulatory Rule Registry (Confirm Before Apply — Never Silent Overwrite)</h3>
              <p className="text-[11px] text-slate-500">Income Tax, TDS/TCS (26Q/24Q/27Q/27EQ) &amp; GST notification updates show Old vs New diff awaiting explicit user approval. Hash: <span className="font-mono">{ruleState?.bundleHash.slice(0, 12) || "—"}</span></p>
            </div>
            <button type="button" disabled={ruleBusy} onClick={() => void loadRules()} className="rounded bg-[#4c3cce] px-3 py-1 font-semibold text-white">Refresh Rules</button>
          </div>
          {ruleMsg && (
            <div className={`rounded border px-3 py-1.5 font-semibold ${/fail|error/i.test(ruleMsg) ? "border-rose-200 bg-rose-50 text-rose-800" : "border-emerald-200 bg-emerald-50 text-emerald-800"}`}>
              {ruleMsg}
            </div>
          )}
          {ruleState && ruleState.pendingProposals.length > 0 && (
            <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50/70 p-3">
              <div className="font-bold text-amber-950">Pending Rule Updates Awaiting Your Confirmation ({ruleState.pendingProposals.length})</div>
              {ruleState.pendingProposals.map((p) => (
                <div key={p.proposalId} className="rounded bg-white border border-amber-200 p-2.5 flex flex-wrap justify-between items-center gap-2">
                  <div>
                    <div className="font-bold text-slate-900">[{p.domain}] {p.notificationRef} (Eff: {formatDateDdMmYy(p.effectiveFrom)})</div>
                    <div className="text-[10px] font-mono text-slate-600">{p.diffs.map((df) => `${df.key}: ${String(df.oldVal)} → ${String(df.newVal)}`).join(" | ")}</div>
                  </div>
                  <div className="flex gap-1.5">
                    <button type="button" disabled={ruleBusy} onClick={() => void decideProposal(p.proposalId, "approve")} className="rounded bg-emerald-700 px-2.5 py-1 text-[10px] font-bold text-white">Approve &amp; Apply</button>
                    <button type="button" disabled={ruleBusy} onClick={() => void decideProposal(p.proposalId, "reject")} className="rounded border border-rose-300 bg-rose-50 px-2.5 py-1 text-[10px] font-bold text-rose-700">Reject</button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {(ruleState?.packs ?? []).map((pk) => (
              <div key={pk.domain} className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1">
                <div className="flex justify-between items-center">
                  <span className="font-mono font-bold text-[#4c3cce]">{pk.domain}</span>
                  <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[9px] font-bold text-indigo-800">{pk.version}</span>
                </div>
                <div className="text-[10px] font-semibold text-slate-800">{pk.notificationRef}</div>
                <div className="text-[10px] text-slate-600">{pk.summary}</div>
                <div className="text-[9px] text-slate-400">Eff: {formatDateDdMmYy(pk.effectiveFrom)} • Source: {pk.sourceUrl}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {subTab === "gstcompliance" && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
            <div className="font-bold text-slate-900">Upcoming GST Filing Calendar</div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {gstMonitor.calendar.map((c) => (
                <div key={c.form} className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5">
                  <div className="font-mono font-bold text-[#4c3cce]">{c.form}</div>
                  <div className="text-[10px] text-slate-600">{c.note}</div>
                  <div className="text-[11px] font-bold text-slate-900 mt-1">Due {c.dueDay}th ({c.daysLeft}d left)</div>
                </div>
              ))}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
            <div className="font-bold text-slate-900">GST Compliance Alerts — Sec 17(5), Rule 86B, Rule 48(4) E-Invoice &amp; RCM ({gstMonitor.alerts.length})</div>
            {gstMonitor.alerts.length === 0 ? (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-800 font-semibold">No GST compliance anomalies detected ✓</div>
            ) : (
              <div className="space-y-1.5">
                {gstMonitor.alerts.map((a) => (
                  <div key={a.id} className={`rounded-lg border px-3 py-2 ${a.severity === "CRITICAL" ? "border-rose-300 bg-rose-50" : a.severity === "WARNING" ? "border-amber-300 bg-amber-50" : "border-sky-200 bg-sky-50"}`}>
                    <div className="flex justify-between font-semibold text-slate-900">
                      <span>[{a.rule}] {a.title}</span>
                      <span className="font-mono">₹{fmt(a.exposureInr)}</span>
                    </div>
                    <div className="text-[10px] text-slate-600">{a.detail}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === "itccompare" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div>
            <div className="font-bold text-slate-900">GST Portal Comparison Sheet — Books Electronic Credit Ledger (Purchase) &amp; Liability Ledger (Sales)</div>
            <p className="text-[11px] text-slate-500">Purchase entries feed Credit Ledger (vs 2A/2B/3B) • Sales entries feed Liability Ledger (vs GSTR-1/3B). Paste CSV (<code className="bg-slate-100 px-1 rounded font-mono text-slate-700">YYYY-MM,gstr1,gstr3bLiab,gstr2a,gstr2b,gstr3bItc</code>) below to compare live.</p>
          </div>
          <textarea
            value={portalCsvText}
            onChange={(e) => setPortalCsvText(e.target.value)}
            rows={2}
            placeholder="Optional GST Portal CSV: 2026-04,180000,180000,120000,115000,115000"
            className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-[11px]"
          />
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="w-full text-[11px] font-mono">
              <thead className="bg-slate-100 border-b text-slate-700">
                <tr>
                  <th className="px-2 py-1.5 text-left">Month</th>
                  <th className="px-2 py-1.5 text-right">Books Liab (Sales)</th>
                  <th className="px-2 py-1.5 text-right">GSTR-1</th>
                  <th className="px-2 py-1.5 text-right">3B Liab</th>
                  <th className="px-2 py-1.5 text-center">Liab</th>
                  <th className="px-2 py-1.5 text-right">Books Credit (Purch)</th>
                  <th className="px-2 py-1.5 text-right">2A ITC</th>
                  <th className="px-2 py-1.5 text-right">2B ITC</th>
                  <th className="px-2 py-1.5 text-right">3B ITC</th>
                  <th className="px-2 py-1.5 text-center">Credit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {gstComparison.rows.map((r) => (
                  <tr key={r.month}>
                    <td className="px-2 py-1 font-bold">{r.month}</td>
                    <td className="px-2 py-1 text-right">₹{fmt(r.booksLiability)}</td>
                    <td className="px-2 py-1 text-right">{r.gstr1Liability !== null ? `₹${fmt(r.gstr1Liability)}` : "—"}</td>
                    <td className="px-2 py-1 text-right">{r.gstr3bLiability !== null ? `₹${fmt(r.gstr3bLiability)}` : "—"}</td>
                    <td className="px-2 py-1 text-center font-sans">
                      <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${r.liabilityStatus === "MATCHED" ? "bg-emerald-100 text-emerald-800" : r.liabilityStatus === "AWAITING_PORTAL" ? "bg-slate-100 text-slate-600" : "bg-rose-100 text-rose-800"}`}>
                        {r.liabilityStatus === "AWAITING_PORTAL" ? "AWAITING" : r.liabilityStatus}
                      </span>
                    </td>
                    <td className="px-2 py-1 text-right">₹{fmt(r.booksCredit)}</td>
                    <td className="px-2 py-1 text-right">{r.gstr2aItc !== null ? `₹${fmt(r.gstr2aItc)}` : "—"}</td>
                    <td className="px-2 py-1 text-right">{r.gstr2bItc !== null ? `₹${fmt(r.gstr2bItc)}` : "—"}</td>
                    <td className="px-2 py-1 text-right">{r.gstr3bItc !== null ? `₹${fmt(r.gstr3bItc)}` : "—"}</td>
                    <td className="px-2 py-1 text-center font-sans">
                      <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${r.creditStatus === "MATCHED" ? "bg-emerald-100 text-emerald-800" : r.creditStatus === "AWAITING_PORTAL" ? "bg-slate-100 text-slate-600" : "bg-rose-100 text-rose-800"}`}>
                        {r.creditStatus === "AWAITING_PORTAL" ? "AWAITING" : r.creditStatus}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-900 text-white font-bold">
                <tr>
                  <td className="px-2 py-1.5">TOTAL</td>
                  <td className="px-2 py-1.5 text-right">₹{fmt(gstComparison.totals.booksLiability)}</td>
                  <td className="px-2 py-1.5 text-right">{gstComparison.totals.liabilityComparedMonths > 0 ? `₹${fmt(gstComparison.totals.gstr1Liability)}` : "—"}</td>
                  <td className="px-2 py-1.5 text-right">{gstComparison.totals.liabilityComparedMonths > 0 ? `₹${fmt(gstComparison.totals.gstr3bLiability)}` : "—"}</td>
                  <td className="px-2 py-1.5 text-center font-sans text-[10px]">{gstComparison.totals.liabilityComparedMonths > 0 ? `${gstComparison.totals.liabilityMatchedMonths}/${gstComparison.totals.liabilityComparedMonths}` : "—"}</td>
                  <td className="px-2 py-1.5 text-right">₹{fmt(gstComparison.totals.booksCredit)}</td>
                  <td className="px-2 py-1.5 text-right">{gstComparison.totals.creditComparedMonths > 0 ? `₹${fmt(gstComparison.totals.gstr2aItc)}` : "—"}</td>
                  <td className="px-2 py-1.5 text-right">{gstComparison.totals.creditComparedMonths > 0 ? `₹${fmt(gstComparison.totals.gstr2bItc)}` : "—"}</td>
                  <td className="px-2 py-1.5 text-right">{gstComparison.totals.creditComparedMonths > 0 ? `₹${fmt(gstComparison.totals.gstr3bItc)}` : "—"}</td>
                  <td className="px-2 py-1.5 text-center font-sans text-[10px]">{gstComparison.totals.creditComparedMonths > 0 ? `${gstComparison.totals.creditMatchedMonths}/${gstComparison.totals.creditComparedMonths}` : "—"}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {subTab === "notes" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-4">
          <div>
            <h3 className="font-bold text-slate-900">Credit Note &amp; Debit Note Engine (Physical Return vs Value Reduction — Sec 34)</h3>
            <p className="text-[11px] text-slate-500">
              By default, Sales/Credit Note routes to <strong>Liability Ledger (Output)</strong> and Purchase/Debit Note routes to <strong>Credit Ledger (Input ITC)</strong>. Background auto-selects IGST or CGST+SGST at the chosen rate; all individual tax ledgers stay searchable in Chart of Accounts &amp; Ledger View.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
            <select value={noteReason} onChange={(e) => setNoteReason(e.target.value as NoteReasonCode)} className="md:col-span-2 rounded-lg border border-indigo-300 bg-indigo-50/40 px-2.5 py-1.5 font-semibold text-indigo-950">
              {CREDIT_DEBIT_NOTE_CATALOG.map((c) => (
                <option key={c.code} value={c.code}>
                  [{c.noteType}] {c.label}
                </option>
              ))}
            </select>
            <input value={notePartyName} onChange={(e) => setNotePartyName(e.target.value)} placeholder="Party Name" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
            <input type="number" value={noteTaxable} onChange={(e) => setNoteTaxable(e.target.value)} placeholder="Taxable Value ₹" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
            <select value={noteGstRate} onChange={(e) => setNoteGstRate(e.target.value)} disabled={!notePreview.meta.reversesGst} className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono disabled:bg-slate-100">
              {["0", "5", "12", "18", "28"].map((r) => <option key={r} value={r}>GST {r}%</option>)}
            </select>
            <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 md:col-span-2">
              <input type="checkbox" checked={noteInterState} onChange={(e) => setNoteInterState(e.target.checked)} />
              Inter-State Supply (Auto-route IGST; unchecked = Auto CGST + SGST)
            </label>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px]">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
              <div className="text-[10px] text-slate-500 uppercase font-bold">Stock / Inventory Impact</div>
              <div className={`font-bold mt-0.5 ${notePreview.stockDirection === "NONE" ? "text-amber-700" : "text-emerald-700"}`}>
                {notePreview.stockDirection === "IN" ? "Physical Return → Stock IN (+)" : notePreview.stockDirection === "OUT" ? "Physical Return → Stock OUT (-)" : "Value Reduction Only → No Stock Change"}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
              <div className="text-[10px] text-slate-500 uppercase font-bold">Auto GST Ledger Routing</div>
              <div className="font-bold text-[#4c3cce] mt-0.5">{notePreview.autoGstRouting?.summary ?? "No GST Reversal (Commercial Note)"}</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
              <div className="text-[10px] text-slate-500 uppercase font-bold">Return Section</div>
              <div className="font-semibold text-slate-800 mt-0.5">{notePreview.meta.gstSection}</div>
            </div>
          </div>
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="w-full text-[11px] font-mono">
              <thead className="bg-slate-100 border-b"><tr><th className="py-1.5 px-2.5 text-left">Dr / Cr</th><th className="py-1.5 px-2.5 text-left">Ledger / Account</th><th className="py-1.5 px-2.5 text-right">Amount ₹</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {notePreview.lines.map((l, idx) => (
                  <tr key={idx}>
                    <td className={`py-1 px-2.5 font-bold ${l.side === "Dr" ? "text-rose-700" : "text-emerald-700"}`}>{l.side}</td>
                    <td className="py-1 px-2.5 font-sans">{l.label}</td>
                    <td className="py-1 px-2.5 text-right font-bold">₹{fmt(l.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={`text-[11px] font-semibold ${notePreview.balanced ? "text-emerald-700" : "text-rose-700"}`}>
            {notePreview.balanced ? `Balanced Double-Entry ✓ Total ₹${fmt(notePreview.grossTotal)} (GST ₹${fmt(notePreview.gstTotal)})` : "Unbalanced entry"}
          </div>
        </div>
      )}

      {subTab === "redflags" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="font-bold text-slate-900 flex items-center gap-1.5">
            <AlertTriangle className="h-4 w-4 text-rose-600" /> Tax Audit Red-Flag Scanner ({redFlags.totalScanned} vouchers scanned)
          </div>
          {redFlags.flags.length === 0 ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-800 font-semibold">
              No Sec 40A(3), 269SS/T, 269ST, duplicate invoice, or Sunday high-value JV red flags detected ✓
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-50 border-b text-slate-600">
                  <tr>
                    <th className="px-2.5 py-1.5 text-left">Severity</th>
                    <th className="px-2.5 py-1.5 text-left">Clause</th>
                    <th className="px-2.5 py-1.5 text-left">Voucher / Date</th>
                    <th className="px-2.5 py-1.5 text-left">Finding &amp; Remediation</th>
                    <th className="px-2.5 py-1.5 text-right">Amount ₹</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {redFlags.flags.map((f) => {
                    const hit = vouchers.find((v) => v.id === f.voucherId);
                    return (
                      <tr key={f.id} onClick={() => { if (hit && onOpenVoucher) onOpenVoucher(hit); }} className={hit && onOpenVoucher ? "cursor-pointer hover:bg-indigo-50/50" : ""}>
                        <td className="px-2.5 py-1.5"><span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${f.severity === "CRITICAL" ? "bg-rose-100 text-rose-800" : f.severity === "HIGH" ? "bg-amber-100 text-amber-900" : "bg-slate-100 text-slate-700"}`}>{f.severity}</span></td>
                        <td className="px-2.5 py-1.5 font-mono text-[10px] text-[#4c3cce]">{f.clauseRef}</td>
                        <td className="px-2.5 py-1.5 font-mono">{f.voucherNo}<div className="text-[10px] text-slate-400">{formatDateDdMmYy(f.postingDate)}</div></td>
                        <td className="px-2.5 py-1.5"><div className="font-semibold text-slate-900">{f.title}</div><div className="text-[10px] text-slate-500">{f.remediation}</div></td>
                        <td className="px-2.5 py-1.5 text-right font-mono font-bold">₹{fmt(f.amount)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subTab === "benford" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
            <div className="flex justify-between items-center">
              <span className="font-bold text-slate-900">Benford&apos;s Law First-Digit Check</span>
              <span className="rounded bg-indigo-100 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce]">{benford.conformity} (MAD {benford.madPct}%)</span>
            </div>
            <div className="overflow-x-auto">
            <table className="w-full text-[11px] font-mono">
              <thead className="bg-slate-50 border-b"><tr><th className="py-1 px-2 text-left">Digit</th><th className="py-1 px-2 text-right">Count</th><th className="py-1 px-2 text-right">Actual %</th><th className="py-1 px-2 text-right">Expected %</th><th className="py-1 px-2 text-right">Δ %</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {benford.digits.map((d) => (
                  <tr key={d.digit}>
                    <td className="py-1 px-2 font-bold">{d.digit}</td>
                    <td className="py-1 px-2 text-right">{d.count}</td>
                    <td className="py-1 px-2 text-right">{d.actualPct}%</td>
                    <td className="py-1 px-2 text-right text-slate-500">{d.expectedPct}%</td>
                    <td className={`py-1 px-2 text-right ${Math.abs(d.deviationPct) > 6 ? "text-rose-700 font-bold" : "text-slate-700"}`}>{d.deviationPct > 0 ? "+" : ""}{d.deviationPct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
            <div className="font-bold text-slate-900">Z-Score Outlier Transactions (Mean ₹{fmt(outliers.mean)}, SD ₹{fmt(outliers.stdDev)})</div>
            {outliers.outliers.length === 0 ? (
              <div className="text-slate-500 italic">No extreme statistical outliers (|z| ≥ 2.5) found in this period.</div>
            ) : (
              <div className="space-y-1.5">
                {outliers.outliers.slice(0, 12).map((o) => (
                  <div key={o.id} className="flex justify-between rounded border border-amber-200 bg-amber-50/50 px-2.5 py-1.5">
                    <span className="truncate font-semibold">{o.label}</span>
                    <span className="font-mono text-rose-700 shrink-0 ml-2">₹{fmt(o.amount)} (z={o.zScore})</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === "forex" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-bold text-slate-900">Multi-Currency Forex Revaluation (Ind AS 21 / AS 11)</div>
            <div className="flex gap-2 items-center font-mono">
              <label className="text-[10px] text-slate-600">USD Spot ₹ <input type="number" step="0.01" value={usdSpot} onChange={(e) => setUsdSpot(e.target.value)} className="w-16 rounded border px-1.5 py-0.5 ml-1" /></label>
              <label className="text-[10px] text-slate-600">EUR Spot ₹ <input type="number" step="0.01" value={eurSpot} onChange={(e) => setEurSpot(e.target.value)} className="w-16 rounded border px-1.5 py-0.5 ml-1" /></label>
            </div>
          </div>
          {fxReval.rows.length === 0 ? (
            <div className="text-slate-500 italic">No open non-INR foreign currency vouchers found in selected period.</div>
          ) : (
            <div className="space-y-2">
              <div className="flex gap-3 font-mono text-[11px]">
                <span className="text-emerald-700 font-bold">Total Gain: ₹{fmt(fxReval.totalGain)}</span>
                <span className="text-rose-700 font-bold">Total Loss: ₹{fmt(fxReval.totalLoss)}</span>
                <span className="text-[#4c3cce] font-bold">Net: ₹{fmt(fxReval.netFxGainOrLoss)}</span>
              </div>
              <div className="overflow-x-auto rounded border border-slate-200">
              <table className="w-full text-[11px] font-mono">
                <thead className="bg-slate-50 border-b"><tr><th className="py-1 px-2 text-left">Voucher / Party</th><th className="py-1 px-2 text-right">FX Amt</th><th className="py-1 px-2 text-right">Booked → Spot</th><th className="py-1 px-2 text-right">FX Diff ₹</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {fxReval.rows.map((r) => (
                    <tr key={r.voucherId}>
                      <td className="py-1 px-2 font-sans">{r.voucherNo} • {r.partyName}</td>
                      <td className="py-1 px-2 text-right">{r.currency} {fmt(r.foreignAmount)}</td>
                      <td className="py-1 px-2 text-right">{r.bookedRateInr} → {r.closingRateInr}</td>
                      <td className={`py-1 px-2 text-right font-bold ${r.fxDiffInr >= 0 ? "text-emerald-700" : "text-rose-700"}`}>₹{fmt(r.fxDiffInr)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          )}
        </div>
      )}

      {subTab === "inventory" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
          <div className="font-bold text-slate-900">Inventory Valuation Comparison — FIFO vs LIFO vs Weighted Average (Ind AS 2)</div>
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="w-full text-[11px] font-mono">
              <thead className="bg-slate-50 border-b"><tr><th className="py-1.5 px-2.5 text-left">SKU / Item</th><th className="py-1.5 px-2 text-right">FIFO Val ₹</th><th className="py-1.5 px-2 text-right">LIFO Val ₹</th><th className="py-1.5 px-2 text-right">Weighted Avg Val ₹</th><th className="py-1.5 px-2 text-right">FIFO vs WA Δ</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {itemValComparisons.map(({ item, cmp }) => (
                  <tr key={item.id}>
                    <td className="py-1 px-2.5 font-sans font-semibold">{item.sku} — {item.name}</td>
                    <td className="py-1 px-2 text-right text-emerald-700">₹{fmt(cmp.fifo.closingValue)}</td>
                    <td className="py-1 px-2 text-right text-amber-800">₹{fmt(cmp.lifo.closingValue)}</td>
                    <td className="py-1 px-2 text-right text-[#4c3cce] font-bold">₹{fmt(cmp.weightedAverage.closingValue)}</td>
                    <td className="py-1 px-2 text-right">₹{fmt(cmp.fifo.closingValue - cmp.weightedAverage.closingValue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === "auditlog" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-bold text-slate-900 flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-emerald-700" /> Tamper-Evident PostgreSQL Audit Log (SHA-256 Hash Chain)
            </div>
            <button type="button" disabled={auditBusy} onClick={() => void verifyAuditTrail()} className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white">
              <RefreshCw className={`h-3.5 w-3.5 ${auditBusy ? "animate-spin" : ""}`} /> Verify Hash Chain
            </button>
          </div>
          {auditErr && <div className="text-rose-700 font-semibold">{auditErr}</div>}
          {auditResp && (
            <div className={`rounded-lg border px-3 py-2 font-semibold flex items-center gap-2 ${auditResp.valid ? "border-emerald-300 bg-emerald-50 text-emerald-800" : "border-rose-300 bg-rose-50 text-rose-800"}`}>
              <CheckCircle2 className="h-4 w-4" />
              {auditResp.valid
                ? `SHA-256 Chain Verified Intact ✓ (${auditResp.checkedCount} immutable record(s) checked)`
                : `INTEGRITY ALERT! Hash chain broken at seq #${auditResp.brokenAtSeq}`}
            </div>
          )}
          {auditResp && auditResp.entries.length > 0 && (
            <div className="overflow-x-auto max-h-72 rounded border border-slate-200">
              <table className="w-full text-[10px] font-mono">
                <thead className="bg-slate-50 border-b"><tr><th className="px-2 py-1 text-left">#</th><th className="px-2 py-1 text-left">Timestamp</th><th className="px-2 py-1 text-left">Action</th><th className="px-2 py-1 text-left">Summary</th><th className="px-2 py-1 text-left">SHA-256</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {auditResp.entries.map((e) => (
                    <tr key={e.seq}>
                      <td className="px-2 py-1 font-bold">{e.seq}</td>
                      <td className="px-2 py-1 whitespace-nowrap">{e.timestamp.slice(0, 19)}</td>
                      <td className="px-2 py-1 text-[#4c3cce]">{e.action}</td>
                      <td className="px-2 py-1 font-sans">{e.summary}</td>
                      <td className="px-2 py-1 text-slate-400">{e.hash.slice(0, 12)}…</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      <UniversalReportDrilldownModal
        tenantId={tenantId}
        target={drillTarget}
        onClose={() => setDrillTarget(null)}
        onOpenVoucherId={(vid) => {
          const hit = vouchers.find((v) => v.id === vid);
          if (hit && onOpenVoucher) onOpenVoucher(hit);
        }}
      />
    </div>
  );
}
