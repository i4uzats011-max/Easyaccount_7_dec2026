"use client";

import { useState } from "react";
import { BarChart3, ChevronDown, ChevronRight, Download, Search, SlidersHorizontal } from "lucide-react";
import { fuzzyScoreText } from "@/lib/fuzzy-ledger-search";
import { buildSafeCsv } from "@/lib/csv-safe";
import { cancelOrDeleteVoucher, type VoucherRowAction } from "@/lib/voucher-actions";

export function fmtInr(n: number | undefined | null): string {
  const v = Number(n || 0);
  return Math.abs(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function MonthlyBarChart({
  data,
  labelKey = "short",
  primaryKey,
  secondaryKey,
  primaryLabel = "Amount",
  secondaryLabel,
  primaryColor = "#4c3cce",
  secondaryColor = "#0ea5e9",
}: {
  data: Array<Record<string, unknown>>;
  labelKey?: string;
  primaryKey: string;
  secondaryKey?: string;
  primaryLabel?: string;
  secondaryLabel?: string;
  primaryColor?: string;
  secondaryColor?: string;
}) {
  const maxVal = Math.max(
    1,
    ...data.map((d) =>
      Math.max(
        Math.abs(Number(d[primaryKey] || 0)),
        secondaryKey ? Math.abs(Number(d[secondaryKey] || 0)) : 0
      )
    )
  );
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
      <div className="flex items-center justify-between text-[11px] mb-2">
        <span className="font-semibold text-slate-700 flex items-center gap-1.5">
          <BarChart3 className="h-3.5 w-3.5 text-[#4c3cce]" /> Monthly Visual Trend
        </span>
        <div className="flex items-center gap-3 text-[10px]">
          <span className="inline-flex items-center gap-1">
            <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: primaryColor }} />
            {primaryLabel}
          </span>
          {secondaryKey && secondaryLabel && (
            <span className="inline-flex items-center gap-1">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: secondaryColor }} />
              {secondaryLabel}
            </span>
          )}
        </div>
      </div>
      <div className="grid grid-cols-12 gap-1.5 items-end h-28 pt-2 px-1">
        {data.map((d, i) => {
          const pVal = Math.abs(Number(d[primaryKey] || 0));
          const sVal = secondaryKey ? Math.abs(Number(d[secondaryKey] || 0)) : 0;
          const pH = Math.max(pVal > 0 ? 4 : 0, Math.round((pVal / maxVal) * 84));
          const sH = Math.max(sVal > 0 ? 4 : 0, Math.round((sVal / maxVal) * 84));
          return (
            <div key={i} className="flex flex-col items-center gap-1 h-full justify-end">
              <div className="flex items-end gap-0.5 w-full justify-center">
                <div
                  title={`${String(d[labelKey] || "")} ${primaryLabel}: ₹${fmtInr(pVal)}`}
                  className="rounded-t transition-all"
                  style={{ width: secondaryKey ? "42%" : "68%", height: `${pH}px`, backgroundColor: primaryColor }}
                />
                {secondaryKey && (
                  <div
                    title={`${String(d[labelKey] || "")} ${secondaryLabel}: ₹${fmtInr(sVal)}`}
                    className="rounded-t transition-all"
                    style={{ width: "42%", height: `${sH}px`, backgroundColor: secondaryColor }}
                  />
                )}
              </div>
              <span className="text-[10px] font-mono text-slate-600">{String(d[labelKey] || "")}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface ColumnarConfig {
  showPartyName: boolean;
  showAddress: boolean;
  showVoucherType: boolean;
  showVoucherNo: boolean;
  showRefNo: boolean;
  showRefDate: boolean;
  showGstin: boolean;
  showTaxRegNo: boolean;
  showServiceTaxNo: boolean;
  showPan: boolean;
  showCstNo: boolean;
  showNarration: boolean;
  showQtyDetails: boolean;
  showAltUnits: boolean;
  showRateDetails: boolean;
  showItemValue: boolean;
  showDrCr: boolean;
  showStockLines: boolean;
  showProfit: boolean;
}

export const DEFAULT_COLUMNAR_CONFIG: ColumnarConfig = {
  showPartyName: true,
  showAddress: false,
  showVoucherType: true,
  showVoucherNo: true,
  showRefNo: false,
  showRefDate: false,
  showGstin: true,
  showTaxRegNo: false,
  showServiceTaxNo: false,
  showPan: true,
  showCstNo: false,
  showNarration: false,
  showQtyDetails: false,
  showAltUnits: false,
  showRateDetails: false,
  showItemValue: false,
  showDrCr: true,
  showStockLines: false,
  showProfit: false,
};

export function ColumnarRegisterAlterationBar({
  config,
  onChange,
  onClose,
}: {
  config: ColumnarConfig;
  onChange: (next: ColumnarConfig) => void;
  onClose: () => void;
}) {
  const toggles: Array<{ key: keyof ColumnarConfig; label: string }> = [
    { key: "showPartyName", label: "Show party name" },
    { key: "showAddress", label: "Show party / consignee address" },
    { key: "showVoucherType", label: "Show voucher type" },
    { key: "showVoucherNo", label: "Show voucher number" },
    { key: "showRefNo", label: "Show ref / supplier invoice no" },
    { key: "showRefDate", label: "Show ref / supplier invoice date" },
    { key: "showGstin", label: "Show party GSTIN / UIN" },
    { key: "showPan", label: "Show PAN" },
    { key: "showTaxRegNo", label: "Show sales tax reg no" },
    { key: "showServiceTaxNo", label: "Show service tax reg no" },
    { key: "showCstNo", label: "Show CST no" },
    { key: "showNarration", label: "Show voucher narration" },
    { key: "showStockLines", label: "Expand stock item lines inline" },
    { key: "showQtyDetails", label: "Show quantity details" },
    { key: "showAltUnits", label: "Show alternate units" },
    { key: "showRateDetails", label: "Show rate details" },
    { key: "showItemValue", label: "Show item value" },
    { key: "showDrCr", label: "Show ledger amounts Dr/Cr" },
    { key: "showProfit", label: "Show gross profit (F7)" },
  ];
  return (
    <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 space-y-2 text-[11px]">
      <div className="flex items-center justify-between">
        <span className="font-bold text-slate-900 flex items-center gap-1.5">
          <SlidersHorizontal className="h-3.5 w-3.5 text-[#4c3cce]" />
          Columnar Register Alteration (F8)
        </span>
        <button type="button" onClick={onClose} className="rounded bg-[#4c3cce] px-2.5 py-1 text-white font-semibold">
          Accept &amp; Apply
        </button>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
        {toggles.map((t) => (
          <label key={t.key} className="flex items-center gap-1.5 bg-white border border-slate-200 rounded px-2 py-1 cursor-pointer">
            <input
              type="checkbox"
              checked={config[t.key]}
              onChange={(e) => onChange({ ...config, [t.key]: e.target.checked })}
            />
            <span className="truncate">{t.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

export function AccountingReportsRenderer({
  subReport,
  data,
  ledgerWise,
  showMonthly,
  columnarEnabled,
  columnarConfig,
  onSetColumnarConfig,
  onCloseColumnar,
  hiddenKeys,
  onHideKey,
  onOpenVoucher,
  onDrillGroup,
  onDrillLedger,
  onDrillRegisterMonth,
  onDrillFlowMonth,
  onDrillStatType,
  outstandingsMode,
  onChangeOutstandingsMode,
  activeVoucherType,
  searchQuery = "",
  tenantId,
  onVoucherMutated,
}: {
  subReport: string;
  data: Record<string, unknown>;
  ledgerWise: boolean;
  showMonthly: boolean;
  columnarEnabled: boolean;
  columnarConfig: ColumnarConfig;
  onSetColumnarConfig: (c: ColumnarConfig) => void;
  onCloseColumnar: () => void;
  hiddenKeys: Set<string>;
  onHideKey: (k: string) => void;
  onOpenVoucher: (voucherId: string, mode?: "view" | "alter") => void;
  onDrillGroup: (groupName: string) => void;
  onDrillLedger: (ledgerName: string, ledgerId?: string) => void;
  onDrillRegisterMonth: (voucherType: string, monthIdx: number) => void;
  onDrillFlowMonth?: (flowKind: "CASH_FLOW" | "FUNDS_FLOW", monthIdx: number, flowDir: "inflow" | "outflow" | "all", monthLabel: string) => void;
  onDrillStatType: (voucherType: string) => void;
  outstandingsMode: "RECEIVABLE" | "PAYABLE" | "DEBTORS_GROUP" | "CREDITORS_GROUP" | "LEDGER";
  onChangeOutstandingsMode: (m: "RECEIVABLE" | "PAYABLE" | "DEBTORS_GROUP" | "CREDITORS_GROUP" | "LEDGER") => void;
  activeVoucherType: string;
  searchQuery?: string;
  tenantId?: string;
  onVoucherMutated?: (msg: string) => void;
}) {
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);
  const [rowActionErr, setRowActionErr] = useState<string | null>(null);
  const handleRowAction = async (action: VoucherRowAction, voucherId: string, voucherNo?: string) => {
    if (!tenantId || !voucherId || rowBusyId) return;
    setRowBusyId(voucherId);
    setRowActionErr(null);
    try {
      const res = await cancelOrDeleteVoucher({ tenantId, voucherId, voucherNumber: voucherNo, action });
      if (res.ok) onVoucherMutated?.(res.message);
      else if (!res.aborted) setRowActionErr(res.error);
    } finally {
      setRowBusyId(null);
    }
  };
  const [selectedMonthFlow, setSelectedMonthFlow] = useState<number | null>(null);
  const [selectedStatAccountKey, setSelectedStatAccountKey] = useState<string | null>(null);
  const [expandedVchIds, setExpandedVchIds] = useState<Set<string>>(new Set());
  const [tbViewMode, setTbViewMode] = useState<"TREE" | "FLAT" | "LEDGER_DETAIL">("LEDGER_DETAIL");
  const [tbShowOpening, setTbShowOpening] = useState(true);
  const [tbShowTxns, setTbShowTxns] = useState(true);
  const [tbShowClosing, setTbShowClosing] = useState(true);
  const [tbLedgerSearch, setTbLedgerSearch] = useState("");
  const [tbLedgerPage, setTbLedgerPage] = useState(1);
  const [tbLedgerPageSize, setTbLedgerPageSize] = useState(100);
  const [expandedTbGroups, setExpandedTbGroups] = useState<Set<string>>(
    () =>
      new Set([
        "Capital Account",
        "Loans (Liability)",
        "Current Liabilities",
        "Fixed Assets",
        "Current Assets",
        "Sales Accounts",
        "Purchase Accounts",
        "Direct Expenses",
        "Indirect Expenses",
      ])
  );

  if (subReport === "trial_balance") {
    type TbTreeNode = {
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
      children: TbTreeNode[];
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
    };

    const rows = (ledgerWise ? (data.ledgerRows as Array<Record<string, unknown>>) : (data.groupRows as Array<Record<string, unknown>>)) ?? [];
    const groupTree = (data.groupTree as TbTreeNode[] | undefined) ?? [];
    const totals = (data.totals as { totalDr: number; totalCr: number; difference: number }) ?? { totalDr: 0, totalCr: 0, difference: 0 };
    const useTree = !ledgerWise && tbViewMode === "TREE" && groupTree.length > 0;

    const collectAllGroupKeys = (nodes: TbTreeNode[]): string[] => {
      const out: string[] = [];
      for (const n of nodes) {
        out.push(n.key);
        if (n.children.length > 0) out.push(...collectAllGroupKeys(n.children));
      }
      return out;
    };

    const toggleTbNode = (key: string) => {
      setExpandedTbGroups((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    };

    const renderTreeRows = (nodes: TbTreeNode[]): React.ReactNode[] => {
      const out: React.ReactNode[] = [];
      for (const node of nodes) {
        if (hiddenKeys.has(node.key)) continue;
        const isOpen = expandedTbGroups.has(node.key);
        const hasExpandable = node.children.length > 0 || node.ledgers.length > 0;
        const isRoot = node.level === 0;
        const indentPx = node.level * 22;

        out.push(
          <tr
            key={`tb-grp-${node.level}-${node.key}`}
            onClick={() => {
              if (hasExpandable) toggleTbNode(node.key);
              else onDrillGroup(node.name);
            }}
            className={`cursor-pointer transition ${
              isRoot
                ? "bg-indigo-50/70 hover:bg-indigo-100/70 border-t border-indigo-200/80"
                : "hover:bg-indigo-50/40"
            }`}
          >
            <td className="py-2 px-3">
              <div
                style={{ paddingLeft: `${indentPx}px` }}
                className={`flex items-center gap-1.5 ${
                  node.level > 0 ? "border-l-2 border-indigo-200/80 pl-2.5 ml-1" : ""
                }`}
              >
                {hasExpandable ? (
                  isOpen ? (
                    <ChevronDown className="h-3.5 w-3.5 text-[#4c3cce] shrink-0" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                  )
                ) : (
                  <span className="w-3.5 shrink-0" />
                )}
                <span
                  className={`${
                    isRoot
                      ? "font-bold text-slate-900 text-[12.5px]"
                      : node.level === 1
                        ? "font-semibold text-slate-800"
                        : "font-medium text-slate-700"
                  }`}
                >
                  {node.name}
                </span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                    isRoot ? "bg-indigo-100 text-[#4c3cce]" : "bg-slate-100 text-slate-500"
                  }`}
                >
                  {node.ledgerCount} {node.ledgerCount === 1 ? "ledger" : "ledgers"}
                </span>
                {!isRoot && node.ledgers.length > 0 && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDrillGroup(node.name);
                    }}
                    className="ml-1 rounded px-1.5 py-0.5 text-[10px] font-semibold text-[#4c3cce] hover:bg-indigo-100"
                    title={`Open full Group Summary for ${node.name}`}
                  >
                    Open →
                  </button>
                )}
              </div>
            </td>
            {showMonthly && (
              <td className={`py-2 px-2 text-right font-mono ${isRoot ? "font-bold" : ""}`}>
                {node.periodDr > 0 ? fmtInr(node.periodDr) : "—"}
              </td>
            )}
            {showMonthly && (
              <td className={`py-2 px-2 text-right font-mono ${isRoot ? "font-bold" : ""}`}>
                {node.periodCr > 0 ? fmtInr(node.periodCr) : "—"}
              </td>
            )}
            <td className={`py-2 px-3 text-right font-mono ${isRoot ? "font-bold text-emerald-900" : "text-emerald-700"}`}>
              {node.closingDr > 0 ? fmtInr(node.closingDr) : "—"}
            </td>
            <td className={`py-2 px-3 text-right font-mono ${isRoot ? "font-bold text-rose-900" : "text-rose-700"}`}>
              {node.closingCr > 0 ? fmtInr(node.closingCr) : "—"}
            </td>
            <td className="py-2 px-2 text-center" onClick={(e) => e.stopPropagation()}>
              <button type="button" onClick={() => onHideKey(node.key)} className="text-[10px] text-slate-400 hover:text-rose-600">×</button>
            </td>
          </tr>
        );

        if (isOpen) {
          if (node.children.length > 0) {
            out.push(...renderTreeRows(node.children));
          }
          // Render direct leaf ledgers when expanded (capped cleanly at 120 inline; "Open →" drills full list)
          if (node.ledgers.length > 0 && node.level >= 0) {
            const visibleLedgers = node.ledgers.slice(0, 120);
            for (const l of visibleLedgers) {
              if (hiddenKeys.has(l.accountId)) continue;
              out.push(
                <tr
                  key={`tb-led-${node.key}-${l.accountId}`}
                  onClick={() => onDrillLedger(l.name, l.accountId)}
                  className="hover:bg-slate-50 cursor-pointer text-[11.5px]"
                >
                  <td className="py-1.5 px-3">
                    <div
                      style={{ paddingLeft: `${(node.level + 1) * 22}px` }}
                      className="flex items-center gap-1.5 border-l-2 border-slate-200 pl-2.5 ml-1 text-slate-700"
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-slate-300 shrink-0" />
                      <span className="font-medium text-slate-800">{l.name}</span>
                      {l.glCode && <span className="font-mono text-[10px] text-slate-400">({l.glCode})</span>}
                    </div>
                  </td>
                  {showMonthly && (
                    <td className="py-1.5 px-2 text-right font-mono text-slate-600">
                      {l.periodDr > 0 ? fmtInr(l.periodDr) : "—"}
                    </td>
                  )}
                  {showMonthly && (
                    <td className="py-1.5 px-2 text-right font-mono text-slate-600">
                      {l.periodCr > 0 ? fmtInr(l.periodCr) : "—"}
                    </td>
                  )}
                  <td className="py-1.5 px-3 text-right font-mono text-emerald-700/90">
                    {l.closingDr > 0 ? fmtInr(l.closingDr) : "—"}
                  </td>
                  <td className="py-1.5 px-3 text-right font-mono text-rose-700/90">
                    {l.closingCr > 0 ? fmtInr(l.closingCr) : "—"}
                  </td>
                  <td className="py-1.5 px-2 text-center" onClick={(e) => e.stopPropagation()}>
                    <button type="button" onClick={() => onHideKey(l.accountId)} className="text-[10px] text-slate-300 hover:text-rose-600">×</button>
                  </td>
                </tr>
              );
            }
          }
        }
      }
      return out;
    };

    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-300 bg-slate-100 p-0.5 font-semibold">
              <button
                type="button"
                onClick={() => setTbViewMode("LEDGER_DETAIL")}
                className={`rounded-md px-3 py-1 transition ${
                  tbViewMode === "LEDGER_DETAIL" ? "bg-[#4c3cce] text-white shadow-xs" : "text-slate-700 hover:text-slate-900"
                }`}
              >
                Ledger | Group | Primary
              </button>
              {!ledgerWise && groupTree.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() => setTbViewMode("TREE")}
                    className={`rounded-md px-3 py-1 transition ${
                      tbViewMode === "TREE" ? "bg-[#4c3cce] text-white shadow-xs" : "text-slate-700 hover:text-slate-900"
                    }`}
                  >
                    Tree View
                  </button>
                  <button
                    type="button"
                    onClick={() => setTbViewMode("FLAT")}
                    className={`rounded-md px-3 py-1 transition ${
                      tbViewMode === "FLAT" ? "bg-white text-slate-900 shadow-xs" : "text-slate-700 hover:text-slate-900"
                    }`}
                  >
                    Flat Groups
                  </button>
                </>
              )}
            </div>
            <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold">
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input type="checkbox" checked={tbShowOpening} onChange={(e) => setTbShowOpening(e.target.checked)} className="accent-[#4c3cce]" />
                Opening
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer ml-1.5">
                <input type="checkbox" checked={tbShowTxns} onChange={(e) => setTbShowTxns(e.target.checked)} className="accent-[#4c3cce]" />
                Dr/Cr Txn
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer ml-1.5">
                <input type="checkbox" checked={tbShowClosing} onChange={(e) => setTbShowClosing(e.target.checked)} className="accent-[#4c3cce]" />
                Closing
              </label>
            </div>
            <span className="text-[10px] font-mono text-indigo-800 bg-indigo-50 border border-indigo-200 rounded px-2 py-1">
              Closing = Opening + Debit − Credit (Dr/Cr)
            </span>
          </div>
          {!ledgerWise && useTree && tbViewMode === "TREE" && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setExpandedTbGroups(new Set(groupTree.map((g) => g.key)))}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Main Groups Only
                </button>
                <button
                  type="button"
                  onClick={() => setExpandedTbGroups(new Set(collectAllGroupKeys(groupTree)))}
                  className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-[#4c3cce] hover:bg-indigo-100"
                >
                  Expand All
                </button>
                <button
                  type="button"
                  onClick={() => setExpandedTbGroups(new Set())}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Collapse All
                </button>
              </div>
          )}
        </div>

        {(tbViewMode === "LEDGER_DETAIL" || ledgerWise) ? (() => {
          const rawAllLedgers = ((data.ledgerRows as Array<Record<string, unknown>>) ?? []).filter(
            (r) => !hiddenKeys.has(String(r.accountId || r.name))
          );
          const q = tbLedgerSearch.trim();
          const allLedgers = q
            ? rawAllLedgers
                .map((r) => ({
                  r,
                  score: fuzzyScoreText(
                    q,
                    String(r.name || ""),
                    `${String(r.groupName || "")} ${String(r.primaryGroup || r.accountGroup || "")}`
                  ),
                }))
                .filter((x) => x.score > 0)
                .sort((a, b) => b.score - a.score || String(a.r.name || "").localeCompare(String(b.r.name || "")))
                .map((x) => x.r)
            : rawAllLedgers;
          const sumOpDr = allLedgers.reduce((s, r) => s + Number(r.openingDr || 0), 0);
          const sumOpCr = allLedgers.reduce((s, r) => s + Number(r.openingCr || 0), 0);
          const sumDr = allLedgers.reduce((s, r) => s + Number(r.periodDr || 0), 0);
          const sumCr = allLedgers.reduce((s, r) => s + Number(r.periodCr || 0), 0);
          const sumClDr = allLedgers.reduce((s, r) => s + Number(r.closingDr || 0), 0);
          const sumClCr = allLedgers.reduce((s, r) => s + Number(r.closingCr || 0), 0);
          const effSize = tbLedgerPageSize <= 0 ? Math.max(1, allLedgers.length) : tbLedgerPageSize;
          const totalPages = Math.max(1, Math.ceil(allLedgers.length / effSize));
          const safePage = Math.min(Math.max(1, tbLedgerPage), totalPages);
          const pageStart = (safePage - 1) * effSize;
          const pageLedgers = allLedgers.slice(pageStart, pageStart + effSize);

          const exportAllLedgersCsv = () => {
            const csv = buildSafeCsv(
              ["Ledger Name", "Group", "Primary Group", "Opening Dr", "Opening Cr", "Debit", "Credit", "Closing Balance", "Dr/Cr"],
              allLedgers.map((r) => {
                const opSigned = Number(r.openingSigned ?? (Number(r.openingDr || 0) - Number(r.openingCr || 0)));
                const pDr = Number(r.periodDr || 0);
                const pCr = Number(r.periodCr || 0);
                const clSigned = Number(r.closingSigned ?? (opSigned + pDr - pCr));
                return [
                  String(r.name || ""),
                  String(r.groupName || ""),
                  String(r.primaryGroup || r.accountGroup || ""),
                  Number(r.openingDr || 0).toFixed(2),
                  Number(r.openingCr || 0).toFixed(2),
                  pDr.toFixed(2),
                  pCr.toFixed(2),
                  Math.abs(clSigned).toFixed(2),
                  Math.abs(clSigned) < 0.005 ? "" : clSigned >= 0 ? "Dr" : "Cr",
                ];
              })
            );
            const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `all_ledgers_${allLedgers.length}.csv`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          };

          const exportAllLedgersXls = () => {
            const esc = (v: unknown) =>
              String(v ?? "")
                .replace(/&/g, "&amp;")
                .replace(/</g, "&lt;")
                .replace(/>/g, "&gt;")
                .replace(/"/g, "&quot;");
            const safe = (v: unknown) => {
              const s = String(v ?? "");
              return s && ["=", "+", "-", "@", "\t", "\r"].includes(s[0]) ? `'${s}` : s;
            };
            const rowsXml = allLedgers
              .map((r) => {
                const opSigned = Number(r.openingSigned ?? (Number(r.openingDr || 0) - Number(r.openingCr || 0)));
                const pDr = Number(r.periodDr || 0);
                const pCr = Number(r.periodCr || 0);
                const clSigned = Number(r.closingSigned ?? (opSigned + pDr - pCr));
                return `<Row><Cell><Data ss:Type="String">${esc(safe(r.name))}</Data></Cell><Cell><Data ss:Type="String">${esc(safe(r.groupName || ""))}</Data></Cell><Cell><Data ss:Type="String">${esc(safe(r.primaryGroup || r.accountGroup || ""))}</Data></Cell><Cell><Data ss:Type="Number">${Number(r.openingDr || 0).toFixed(2)}</Data></Cell><Cell><Data ss:Type="Number">${Number(r.openingCr || 0).toFixed(2)}</Data></Cell><Cell><Data ss:Type="Number">${pDr.toFixed(2)}</Data></Cell><Cell><Data ss:Type="Number">${pCr.toFixed(2)}</Data></Cell><Cell><Data ss:Type="Number">${Math.abs(clSigned).toFixed(2)}</Data></Cell><Cell><Data ss:Type="String">${Math.abs(clSigned) < 0.005 ? "" : clSigned >= 0 ? "Dr" : "Cr"}</Data></Cell></Row>`;
              })
              .join("");
            const xml = `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Styles><Style ss:ID="hdr"><Font ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#1E3A5F" ss:Pattern="Solid"/></Style></Styles><Worksheet ss:Name="All Ledgers"><Table><Row><Cell ss:StyleID="hdr"><Data ss:Type="String">Ledger Name</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">Group</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">Primary Group</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">Opening Dr</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">Opening Cr</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">Debit</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">Credit</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">Closing Balance</Data></Cell><Cell ss:StyleID="hdr"><Data ss:Type="String">Dr/Cr</Data></Cell></Row>${rowsXml}</Table></Worksheet></Workbook>`;
            const blob = new Blob([xml], { type: "application/vnd.ms-excel;charset=utf-8;" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `all_ledgers_${allLedgers.length}.xls`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          };

          return (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px]">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="relative inline-flex items-center">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2 pointer-events-none" />
                    <input
                      type="text"
                      value={tbLedgerSearch}
                      onChange={(e) => { setTbLedgerSearch(e.target.value); setTbLedgerPage(1); }}
                      placeholder="Filter ledger, group..."
                      className="rounded-md border border-slate-300 bg-white pl-7 pr-2 py-1 text-[11px] w-48 focus:outline-none focus:border-[#4c3cce]"
                    />
                  </label>
                  <span className="text-slate-600 font-semibold">
                    Showing <strong className="font-mono">{allLedgers.length === 0 ? 0 : pageStart + 1}–{Math.min(pageStart + effSize, allLedgers.length)}</strong> of <strong className="font-mono">{allLedgers.length}</strong> ledgers
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <select
                    value={tbLedgerPageSize}
                    onChange={(e) => { setTbLedgerPageSize(Number(e.target.value)); setTbLedgerPage(1); }}
                    className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold"
                    aria-label="Ledgers per page"
                  >
                    <option value={50}>50 / page</option>
                    <option value={100}>100 / page</option>
                    <option value={250}>250 / page</option>
                    <option value={0}>All ({allLedgers.length})</option>
                  </select>
                  {totalPages > 1 && (
                    <div className="inline-flex items-center gap-1">
                      <button type="button" disabled={safePage <= 1} onClick={() => setTbLedgerPage(1)} className="rounded border border-slate-300 bg-white px-1.5 py-0.5 disabled:opacity-40 font-semibold">«</button>
                      <button type="button" disabled={safePage <= 1} onClick={() => setTbLedgerPage((p) => Math.max(1, p - 1))} className="rounded border border-slate-300 bg-white px-2 py-0.5 disabled:opacity-40 font-semibold">Prev</button>
                      <span className="font-mono font-bold px-1">{safePage}/{totalPages}</span>
                      <button type="button" disabled={safePage >= totalPages} onClick={() => setTbLedgerPage((p) => Math.min(totalPages, p + 1))} className="rounded border border-slate-300 bg-white px-2 py-0.5 disabled:opacity-40 font-semibold">Next</button>
                      <button type="button" disabled={safePage >= totalPages} onClick={() => setTbLedgerPage(totalPages)} className="rounded border border-slate-300 bg-white px-1.5 py-0.5 disabled:opacity-40 font-semibold">»</button>
                    </div>
                  )}
                  <button type="button" onClick={exportAllLedgersXls} className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2 py-1 font-semibold text-emerald-900">
                    <Download className="h-3 w-3" /> Excel
                  </button>
                  <button type="button" onClick={exportAllLedgersCsv} className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white hover:bg-slate-100 px-2 py-1 font-semibold text-slate-700">
                    <Download className="h-3 w-3" /> CSV
                  </button>
                </div>
              </div>
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                    <tr>
                      <th className="py-2 px-3 text-left">Ledger Name (Click → Start-to-End Ledger)</th>
                      <th className="py-2 px-2 text-left">Group</th>
                      <th className="py-2 px-2 text-left">Primary Group</th>
                      {tbShowOpening && <th className="py-2 px-2.5 text-right">Opening Balance</th>}
                      {tbShowTxns && <th className="py-2 px-2.5 text-right">Debit Amount (₹)</th>}
                      {tbShowTxns && <th className="py-2 px-2.5 text-right">Credit Amount (₹)</th>}
                      {tbShowClosing && <th className="py-2 px-3 text-right">Closing Balance (Dr/Cr)</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {pageLedgers.length === 0 ? (
                      <tr><td colSpan={7} className="py-6 text-center text-slate-400">No active ledger balances matching filter.</td></tr>
                    ) : pageLedgers.map((r, idx) => {
                    const opSigned = Number(r.openingSigned ?? (Number(r.openingDr || 0) - Number(r.openingCr || 0)));
                    const pDr = Number(r.periodDr || 0);
                    const pCr = Number(r.periodCr || 0);
                    const clSigned = Number(r.closingSigned ?? (opSigned + pDr - pCr));
                    return (
                      <tr
                        key={String(r.accountId || idx)}
                        onClick={() => onDrillLedger(String(r.name), String(r.accountId || ""))}
                        className="hover:bg-indigo-50/70 cursor-pointer"
                      >
                        <td className="py-1.5 px-3 font-semibold text-slate-900 underline decoration-indigo-300 underline-offset-2">{String(r.name)}</td>
                        <td className="py-1.5 px-2 text-slate-700" onClick={(e) => { e.stopPropagation(); onDrillGroup(String(r.groupName || "")); }}>
                          <span className="hover:text-[#4c3cce] hover:underline">{String(r.groupName || "—")}</span>
                        </td>
                        <td className="py-1.5 px-2 text-slate-600" onClick={(e) => { e.stopPropagation(); onDrillGroup(String(r.primaryGroup || r.accountGroup || "")); }}>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold hover:bg-indigo-100 hover:text-[#4c3cce]">{String(r.primaryGroup || r.accountGroup || "—")}</span>
                        </td>
                        {tbShowOpening && (
                          <td className="py-1.5 px-2.5 text-right font-mono text-slate-700 whitespace-nowrap">
                            {Math.abs(opSigned) > 0.005 ? `₹${fmtInr(Math.abs(opSigned))} ${opSigned >= 0 ? "Dr" : "Cr"}` : "—"}
                          </td>
                        )}
                        {tbShowTxns && (
                          <td className="py-1.5 px-2.5 text-right font-mono text-sky-800 whitespace-nowrap">
                            {pDr > 0 ? `₹${fmtInr(pDr)}` : "—"}
                          </td>
                        )}
                        {tbShowTxns && (
                          <td className="py-1.5 px-2.5 text-right font-mono text-emerald-800 whitespace-nowrap">
                            {pCr > 0 ? `₹${fmtInr(pCr)}` : "—"}
                          </td>
                        )}
                        {tbShowClosing && (
                          <td className={`py-1.5 px-3 text-right font-mono font-bold whitespace-nowrap ${clSigned >= 0 ? "text-emerald-800" : "text-rose-800"}`}>
                            {Math.abs(clSigned) > 0.005 ? `₹${fmtInr(Math.abs(clSigned))} ${clSigned >= 0 ? "Dr" : "Cr"}` : "₹0.00"}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-slate-900 text-white font-bold font-mono">
                  <tr>
                    <td colSpan={3} className="py-2 px-3 font-sans">TOTAL ({allLedgers.length} Ledgers)</td>
                    {tbShowOpening && <td className="py-2 px-2.5 text-right whitespace-nowrap">Dr ₹{fmtInr(sumOpDr)} / Cr ₹{fmtInr(sumOpCr)}</td>}
                    {tbShowTxns && <td className="py-2 px-2.5 text-right whitespace-nowrap">₹{fmtInr(sumDr)}</td>}
                    {tbShowTxns && <td className="py-2 px-2.5 text-right whitespace-nowrap">₹{fmtInr(sumCr)}</td>}
                    {tbShowClosing && <td className="py-2 px-3 text-right whitespace-nowrap">Dr ₹{fmtInr(sumClDr)} / Cr ₹{fmtInr(sumClCr)}</td>}
                  </tr>
                </tfoot>
              </table>
            </div>
            </div>
          );
        })() : (
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-xs">
            <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
              <tr>
                <th className="py-2 px-3 text-left">
                  Particulars ({useTree ? "Main Group Tree" : "Flat Group Summary"})
                </th>
                {showMonthly && <th className="py-2 px-2 text-right">Period Dr</th>}
                {showMonthly && <th className="py-2 px-2 text-right">Period Cr</th>}
                <th className="py-2 px-3 text-right">Closing Debit (₹)</th>
                <th className="py-2 px-3 text-right">Closing Credit (₹)</th>
                <th className="py-2 px-2 text-center w-10">Hide</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {useTree
                ? renderTreeRows(groupTree)
                : rows
                    .filter((r) => !hiddenKeys.has(String(r.accountId || r.groupName)))
                    .map((r, idx) => {
                      const key = String(r.accountId || r.groupName || idx);
                      return (
                        <tr
                          key={key}
                          onClick={() => {
                            if (ledgerWise) onDrillLedger(String(r.name), String(r.accountId || ""));
                            else onDrillGroup(String(r.groupName));
                          }}
                          className="hover:bg-indigo-50/50 cursor-pointer"
                        >
                          <td className="py-2 px-3 font-semibold text-slate-900">
                            {String(ledgerWise ? r.name : r.groupName)}
                            {!ledgerWise && <span className="ml-2 text-[10px] text-slate-500">({String(r.ledgerCount || 0)} ledgers)</span>}
                          </td>
                          {showMonthly && <td className="py-2 px-2 text-right font-mono">{Number(r.periodDr || 0) > 0 ? fmtInr(Number(r.periodDr)) : "—"}</td>}
                          {showMonthly && <td className="py-2 px-2 text-right font-mono">{Number(r.periodCr || 0) > 0 ? fmtInr(Number(r.periodCr)) : "—"}</td>}
                          <td className="py-2 px-3 text-right font-mono text-emerald-700">{Number(r.closingDr || 0) > 0 ? fmtInr(Number(r.closingDr)) : "—"}</td>
                          <td className="py-2 px-3 text-right font-mono text-rose-700">{Number(r.closingCr || 0) > 0 ? fmtInr(Number(r.closingCr)) : "—"}</td>
                          <td className="py-2 px-2 text-center" onClick={(e) => e.stopPropagation()}>
                            <button type="button" onClick={() => onHideKey(key)} className="text-[10px] text-slate-400 hover:text-rose-600">×</button>
                          </td>
                        </tr>
                      );
                    })}
            </tbody>
            <tfoot className="bg-slate-50 border-t-2 border-slate-300 font-bold font-mono">
              <tr>
                <td className="py-2 px-3 font-sans" colSpan={showMonthly ? 3 : 1}>Grand Total</td>
                <td className="py-2 px-3 text-right text-emerald-800">₹{fmtInr(totals.totalDr)}</td>
                <td className="py-2 px-3 text-right text-rose-800">₹{fmtInr(totals.totalCr)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
        )}
        {Math.abs(totals.difference) > 0.01 && (
          <div className="text-xs rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900 font-semibold">
            Difference in Opening/Closing Balances: ₹{fmtInr(totals.difference)} ({totals.difference > 0 ? "Dr" : "Cr"})
          </div>
        )}
      </div>
    );
  }

  if (subReport === "cash_flow" || subReport === "funds_flow") {
    const monthly = (data.monthly as Array<Record<string, unknown>>) ?? [];
    const wc = (data.workingCapitalSummary as Record<string, number>) ?? {};
    const drillRow = selectedMonthFlow !== null ? monthly.find((m) => Number(m.idx) === selectedMonthFlow) : null;
    const isCash = subReport === "cash_flow";

    return (
      <div className="space-y-3">
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-xs">
            <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
              <tr>
                <th className="py-2 px-3 text-left">Month</th>
                {isCash ? (
                  <>
                    <th className="py-2 px-3 text-right">Inflow (₹)</th>
                    <th className="py-2 px-3 text-right">Outflow (₹)</th>
                    <th className="py-2 px-3 text-right">Nett Flow (₹)</th>
                  </>
                ) : (
                  <>
                    <th className="py-2 px-3 text-right">WC Opening (₹)</th>
                    <th className="py-2 px-3 text-right">WC Closing (₹)</th>
                    <th className="py-2 px-3 text-right">Funds Flow (₹)</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono">
              {monthly.map((m) => (
                <tr
                  key={String(m.month)}
                  onClick={() => setSelectedMonthFlow(Number(m.idx))}
                  className={`cursor-pointer hover:bg-indigo-50/50 ${selectedMonthFlow === Number(m.idx) ? "bg-indigo-50 font-bold" : ""}`}
                >
                  <td className="py-1.5 px-3 font-sans font-semibold">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedMonthFlow(Number(m.idx));
                        if (onDrillFlowMonth) onDrillFlowMonth(isCash ? "CASH_FLOW" : "FUNDS_FLOW", Number(m.idx), "all", String(m.month));
                      }}
                      className="underline decoration-indigo-300 underline-offset-2 hover:text-[#4c3cce] cursor-pointer text-left"
                    >
                      {String(m.month)}
                    </button>
                  </td>
                  {isCash ? (
                    <>
                      <td className="py-1.5 px-3 text-right text-emerald-700">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedMonthFlow(Number(m.idx));
                            if (onDrillFlowMonth) onDrillFlowMonth("CASH_FLOW", Number(m.idx), "inflow", String(m.month));
                          }}
                          className="underline decoration-emerald-400/70 underline-offset-2 hover:text-emerald-950 cursor-pointer"
                        >
                          {fmtInr(Number(m.inflow))}
                        </button>
                      </td>
                      <td className="py-1.5 px-3 text-right text-rose-700">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedMonthFlow(Number(m.idx));
                            if (onDrillFlowMonth) onDrillFlowMonth("CASH_FLOW", Number(m.idx), "outflow", String(m.month));
                          }}
                          className="underline decoration-rose-400/70 underline-offset-2 hover:text-rose-950 cursor-pointer"
                        >
                          {fmtInr(Number(m.outflow))}
                        </button>
                      </td>
                      <td className="py-1.5 px-3 text-right font-bold">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedMonthFlow(Number(m.idx));
                            if (onDrillFlowMonth) onDrillFlowMonth("CASH_FLOW", Number(m.idx), "all", String(m.month));
                          }}
                          className="underline decoration-slate-400/70 underline-offset-2 hover:text-[#4c3cce] cursor-pointer"
                        >
                          {fmtInr(Number(m.nettFlow))} {Number(m.nettFlow) >= 0 ? "In" : "Out"}
                        </button>
                      </td>
                    </>
                  ) : (
                    <>
                      <td className="py-1.5 px-3 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedMonthFlow(Number(m.idx));
                            if (onDrillFlowMonth) onDrillFlowMonth("FUNDS_FLOW", Number(m.idx), "all", String(m.month));
                          }}
                          className="underline decoration-slate-300 underline-offset-2 hover:text-[#4c3cce] cursor-pointer"
                        >
                          {fmtInr(Number(m.wcOpening))}
                        </button>
                      </td>
                      <td className="py-1.5 px-3 text-right">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedMonthFlow(Number(m.idx));
                            if (onDrillFlowMonth) onDrillFlowMonth("FUNDS_FLOW", Number(m.idx), "all", String(m.month));
                          }}
                          className="underline decoration-slate-300 underline-offset-2 hover:text-[#4c3cce] cursor-pointer"
                        >
                          {fmtInr(Number(m.wcClosing))}
                        </button>
                      </td>
                      <td className="py-1.5 px-3 text-right font-bold">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedMonthFlow(Number(m.idx));
                            if (onDrillFlowMonth) onDrillFlowMonth("FUNDS_FLOW", Number(m.idx), "all", String(m.month));
                          }}
                          className="underline decoration-indigo-400 underline-offset-2 hover:text-[#4c3cce] cursor-pointer"
                        >
                          {fmtInr(Number(m.fundsFlow))}
                        </button>
                      </td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <MonthlyBarChart
          data={monthly}
          primaryKey={isCash ? "inflow" : "wcClosing"}
          secondaryKey={isCash ? "outflow" : "fundsFlow"}
          primaryLabel={isCash ? "Inflow" : "Working Capital"}
          secondaryLabel={isCash ? "Outflow" : "Funds Flow"}
          primaryColor="#10b981"
          secondaryColor="#f43f5e"
        />

        {drillRow && isCash && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/30 p-3 space-y-1 text-xs">
              <div className="font-bold text-emerald-900">Inflow Breakdown — {String(drillRow.month)}</div>
              {((drillRow.inflowBreakdown as Array<{ group: string; amount: number }>) ?? []).map((x) => (
                <button
                  key={x.group}
                  type="button"
                  onClick={() => onDrillGroup(x.group)}
                  className="w-full flex justify-between font-mono text-[11px] rounded px-1.5 py-0.5 hover:bg-emerald-100 hover:text-emerald-950 cursor-pointer text-left"
                >
                  <span className="font-sans underline decoration-emerald-400/70 underline-offset-2">{x.group}</span>
                  <span>₹{fmtInr(x.amount)}</span>
                </button>
              ))}
            </div>
            <div className="rounded-xl border border-rose-200 bg-rose-50/30 p-3 space-y-1 text-xs">
              <div className="font-bold text-rose-900">Outflow Breakdown — {String(drillRow.month)}</div>
              {((drillRow.outflowBreakdown as Array<{ group: string; amount: number }>) ?? []).map((x) => (
                <button
                  key={x.group}
                  type="button"
                  onClick={() => onDrillGroup(x.group)}
                  className="w-full flex justify-between font-mono text-[11px] rounded px-1.5 py-0.5 hover:bg-rose-100 hover:text-rose-950 cursor-pointer text-left"
                >
                  <span className="font-sans underline decoration-rose-400/70 underline-offset-2">{x.group}</span>
                  <span>₹{fmtInr(x.amount)}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {!isCash && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="rounded-xl border border-slate-200 p-3 space-y-1">
              <div className="font-bold text-slate-900">Sources of Funds</div>
              {((data.sources as Array<{ name: string; group: string; amount: number }>) ?? []).slice(0, 12).map((s, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onDrillLedger(s.name)}
                  className="w-full flex justify-between font-mono text-[11px] rounded px-1.5 py-0.5 hover:bg-emerald-50 cursor-pointer text-left"
                >
                  <span className="font-sans truncate pr-2 underline decoration-emerald-400/70 underline-offset-2">{s.name}</span>
                  <span className="text-emerald-700 shrink-0">₹{fmtInr(s.amount)}</span>
                </button>
              ))}
            </div>
            <div className="rounded-xl border border-slate-200 p-3 space-y-1">
              <div className="font-bold text-slate-900">Applications &amp; Working Capital</div>
              {((data.applications as Array<{ name: string; group: string; amount: number }>) ?? []).slice(0, 10).map((s, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onDrillLedger(s.name)}
                  className="w-full flex justify-between font-mono text-[11px] rounded px-1.5 py-0.5 hover:bg-rose-50 cursor-pointer text-left"
                >
                  <span className="font-sans truncate pr-2 underline decoration-rose-400/70 underline-offset-2">{s.name}</span>
                  <span className="text-rose-700 shrink-0">₹{fmtInr(s.amount)}</span>
                </button>
              ))}
              <div className="pt-2 border-t border-slate-200 font-mono text-[11px] flex justify-between font-bold">
                <span>Working Capital (Open / Close)</span>
                <span>₹{fmtInr(wc.openingWC)} → ₹{fmtInr(wc.closingWC)}</span>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (subReport === "register_monthly") {
    const monthly = (data.monthly as Array<Record<string, unknown>>) ?? [];
    const isValue = data.displayMode === "VALUE";
    const totals = (data.totals as Record<string, number>) ?? {};
    return (
      <div className="space-y-3">
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-xs">
            <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
              <tr>
                <th className="py-2 px-3 text-left">Month ({activeVoucherType} Register)</th>
                {isValue ? (
                  <>
                    <th className="py-2 px-3 text-right">Debit (₹)</th>
                    <th className="py-2 px-3 text-right">Credit (₹)</th>
                    <th className="py-2 px-3 text-right">Closing Balance (₹)</th>
                  </>
                ) : (
                  <>
                    <th className="py-2 px-3 text-right">Total Vouchers</th>
                    <th className="py-2 px-3 text-right">(Cancelled)</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono">
              {monthly.map((m) => (
                <tr
                  key={String(m.month)}
                  onClick={() => onDrillRegisterMonth(activeVoucherType, Number(m.monthIdx))}
                  className="hover:bg-indigo-50/60 cursor-pointer"
                >
                  <td className="py-2 px-3 font-sans font-semibold text-slate-900">{String(m.month)}</td>
                  {isValue ? (
                    <>
                      <td className="py-2 px-3 text-right">{Number(m.debit) > 0 ? fmtInr(Number(m.debit)) : "—"}</td>
                      <td className="py-2 px-3 text-right">{Number(m.credit) > 0 ? fmtInr(Number(m.credit)) : "—"}</td>
                      <td className="py-2 px-3 text-right font-bold">{fmtInr(Number(m.closingBalance))} {String(m.closingType || "")}</td>
                    </>
                  ) : (
                    <>
                      <td className="py-2 px-3 text-right font-bold">{String(m.totalVouchers || 0)}</td>
                      <td className="py-2 px-3 text-right text-rose-600">{Number(m.cancelledVouchers) > 0 ? `(${m.cancelledVouchers})` : "—"}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot className="bg-slate-50 border-t-2 border-slate-300 font-bold font-mono">
              <tr>
                <td className="py-2 px-3 font-sans">Grand Total</td>
                {isValue ? (
                  <>
                    <td className="py-2 px-3 text-right">₹{fmtInr(totals.debit)}</td>
                    <td className="py-2 px-3 text-right">₹{fmtInr(totals.credit)}</td>
                    <td className="py-2 px-3 text-right">
                      ₹{fmtInr(totals.closingBalance)}{Math.abs(Number(totals.closingBalance || 0)) > 0.005 ? ` ${Number(totals.closingBalance || 0) >= 0 ? "Dr" : "Cr"}` : ""}
                    </td>
                  </>
                ) : (
                  <>
                    <td className="py-2 px-3 text-right">{totals.totalVouchers || 0}</td>
                    <td className="py-2 px-3 text-right text-rose-700">{totals.cancelledVouchers || 0}</td>
                  </>
                )}
              </tr>
            </tfoot>
          </table>
        </div>
        {isValue && (
          <MonthlyBarChart
            data={monthly}
            primaryKey={
              activeVoucherType === "SALES" ||
              activeVoucherType === "DEBIT_NOTE" ||
              activeVoucherType === "RECEIPT" ||
              activeVoucherType === "CONTRA"
                ? "credit"
                : "debit"
            }
            primaryLabel={
              activeVoucherType === "SALES"
                ? "Monthly Sales"
                : activeVoucherType === "PURCHASE"
                  ? "Monthly Purchases"
                  : `Monthly ${activeVoucherType.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())}`
            }
            primaryColor="#e11d48"
          />
        )}
      </div>
    );
  }

  if (subReport === "day_book" || subReport === "register_columnar") {
    const rows = (data.rows as Array<Record<string, unknown>>) ?? [];
    const totals = (data.totals as Record<string, number>) ?? {};
    const dynamicCols = columnarEnabled ? ((data.dynamicLedgerCols as string[]) ?? []).slice(0, 8) : [];
    const isPurchase = activeVoucherType === "PURCHASE";

    return (
      <div className="space-y-3">
        {columnarEnabled && (
          <ColumnarRegisterAlterationBar config={columnarConfig} onChange={onSetColumnarConfig} onClose={onCloseColumnar} />
        )}
        {rowActionErr && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-[11px] text-rose-800 flex items-center justify-between">
            <span>{rowActionErr}</span>
            <button type="button" onClick={() => setRowActionErr(null)} className="font-bold">×</button>
          </div>
        )}
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-[11px]">
            <thead className="bg-slate-100 border-b border-slate-200 text-slate-700 whitespace-nowrap">
              <tr>
                <th className="py-2 px-2 text-left">Date</th>
                {columnarConfig.showPartyName && <th className="py-2 px-2 text-left">Particulars</th>}
                {columnarEnabled && columnarConfig.showAddress && (
                  <th className="py-2 px-2 text-left">{isPurchase || activeVoucherType === "SALES" ? "Consignee Address" : "Party Address"}</th>
                )}
                {columnarConfig.showVoucherType && <th className="py-2 px-2 text-left">Vch Type</th>}
                {columnarConfig.showVoucherNo && <th className="py-2 px-2 text-left">Vch No.</th>}
                {columnarEnabled && columnarConfig.showRefNo && (
                  <th className="py-2 px-2 text-left">{isPurchase ? "Supplier Invoice No." : "Ref. No."}</th>
                )}
                {columnarEnabled && columnarConfig.showRefDate && (
                  <th className="py-2 px-2 text-left">{isPurchase ? "Supplier Invoice Date" : "Ref. Date"}</th>
                )}
                {columnarEnabled && columnarConfig.showGstin && <th className="py-2 px-2 text-left">GSTIN/UIN</th>}
                {columnarEnabled && columnarConfig.showPan && <th className="py-2 px-2 text-left">PAN No.</th>}
                {columnarEnabled && columnarConfig.showNarration && <th className="py-2 px-2 text-left">Narration</th>}
                {columnarConfig.showDrCr && <th className="py-2 px-2 text-right">Debit (₹)</th>}
                {columnarConfig.showDrCr && <th className="py-2 px-2 text-right">Credit (₹)</th>}
                {columnarConfig.showProfit && <th className="py-2 px-2 text-right text-indigo-700">Gross Profit</th>}
                {dynamicCols.map((col) => (
                  <th key={col} className="py-2 px-2 text-right bg-indigo-50/60">{col}</th>
                ))}
                <th className="py-2 px-2 text-right whitespace-nowrap">Open Mode</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows
                .filter((r) => !hiddenKeys.has(String(r.id)))
                .map((r) => {
                  const id = String(r.id);
                  const items = (r.stockItems as Array<Record<string, unknown>>) ?? [];
                  const expanded = columnarConfig.showStockLines || expandedVchIds.has(id);
                  const ledgerBreakdown = (r.ledgerBreakdown as Record<string, number>) ?? {};
                  return (
                    <tr
                      key={id}
                      onClick={() => onOpenVoucher(id)}
                      className={`hover:bg-indigo-50/50 cursor-pointer align-top ${r.status === "CANCELLED" ? "text-slate-400 italic" : ""}`}
                    >
                      <td className="py-1.5 px-2 font-mono whitespace-nowrap">{String(r.postingDate)}</td>
                      {columnarConfig.showPartyName && (
                        <td className="py-1.5 px-2">
                          <div className="flex items-center gap-1 font-semibold text-slate-900">
                            {items.length > 0 && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  const next = new Set(expandedVchIds);
                                  if (next.has(id)) next.delete(id);
                                  else next.add(id);
                                  setExpandedVchIds(next);
                                }}
                                className="text-slate-400 hover:text-[#4c3cce]"
                              >
                                {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                              </button>
                            )}
                            <span>{String(r.partyName || r.voucherType)}</span>
                          </div>
                          {expanded && items.length > 0 && (
                            <div className="pl-4 mt-1 space-y-0.5 text-[10px] italic text-slate-600">
                              {items.map((it, idx) => (
                                <div key={idx}>
                                  {String(it.itemName)}
                                  {columnarConfig.showQtyDetails && ` • ${Number(it.qty)} ${String(it.unitCode)}`}
                                  {columnarConfig.showAltUnits && Number(it.altQty) > 0 && ` (${Number(it.altQty)} ${String(it.altUnitCode)})`}
                                  {columnarConfig.showRateDetails && ` @ ₹${fmtInr(Number(it.rate))}`}
                                  {columnarConfig.showItemValue && ` = ₹${fmtInr(Number(it.taxableAmount))}`}
                                </div>
                              ))}
                            </div>
                          )}
                        </td>
                      )}
                      {columnarEnabled && columnarConfig.showAddress && (
                        <td className="py-1.5 px-2 text-[10px] text-slate-600 max-w-[180px] whitespace-normal">{String(r.consigneeAddress || r.partyAddress || "")}</td>
                      )}
                      {columnarConfig.showVoucherType && <td className="py-1.5 px-2 whitespace-nowrap">{String(r.voucherType)}</td>}
                      {columnarConfig.showVoucherNo && <td className="py-1.5 px-2 font-mono whitespace-nowrap">{String(r.voucherNumber)}</td>}
                      {columnarEnabled && columnarConfig.showRefNo && <td className="py-1.5 px-2 font-mono">{String(r.supplierInvoiceNo || "")}</td>}
                      {columnarEnabled && columnarConfig.showRefDate && <td className="py-1.5 px-2 font-mono">{String(r.supplierInvoiceDate || "")}</td>}
                      {columnarEnabled && columnarConfig.showGstin && <td className="py-1.5 px-2 font-mono">{String(r.gstin || "")}</td>}
                      {columnarEnabled && columnarConfig.showPan && <td className="py-1.5 px-2 font-mono text-[#4c3cce]">{String(r.pan || "")}</td>}
                      {columnarEnabled && columnarConfig.showNarration && <td className="py-1.5 px-2 text-[10px] max-w-[180px]">{String(r.narration || "")}</td>}
                      {columnarConfig.showDrCr && <td className="py-1.5 px-2 text-right font-mono">{Number(r.debitAmount) > 0 ? fmtInr(Number(r.debitAmount)) : ""}</td>}
                      {columnarConfig.showDrCr && <td className="py-1.5 px-2 text-right font-mono">{Number(r.creditAmount) > 0 ? fmtInr(Number(r.creditAmount)) : ""}</td>}
                      {columnarConfig.showProfit && <td className="py-1.5 px-2 text-right font-mono text-indigo-700">{Number(r.grossProfit) !== 0 ? fmtInr(Number(r.grossProfit)) : ""}</td>}
                      {dynamicCols.map((col) => (
                        <td key={col} className="py-1.5 px-2 text-right font-mono bg-indigo-50/20">
                          {ledgerBreakdown[col] ? `${fmtInr(ledgerBreakdown[col])} ${ledgerBreakdown[col] >= 0 ? "Dr" : "Cr"}` : ""}
                        </td>
                      ))}
                      <td className="py-1.5 px-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => onOpenVoucher(id, "view")}
                            className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800 hover:bg-sky-100"
                          >
                            Read-Only
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenVoucher(id, "alter")}
                            className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 hover:bg-amber-100"
                          >
                            Alter
                          </button>
                          {tenantId && r.status !== "CANCELLED" && (
                            <button
                              type="button"
                              disabled={rowBusyId === id}
                              onClick={() => void handleRowAction("cancel", id, String(r.voucherNumber || ""))}
                              title="Cancel voucher (sets CANCELLED, keeps serial for GSTR-1 Table 13)"
                              className="rounded border border-orange-300 bg-orange-50 px-1.5 py-0.5 text-[10px] font-semibold text-orange-900 hover:bg-orange-100 disabled:opacity-40"
                            >
                              Cancel
                            </button>
                          )}
                          {tenantId && (
                            <button
                              type="button"
                              disabled={rowBusyId === id}
                              onClick={() => void handleRowAction("delete", id, String(r.voucherNumber || ""))}
                              title="Permanently delete voucher (requires Delete permission)"
                              className="rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-40"
                            >
                              Del
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
            <tfoot className="bg-slate-50 border-t-2 border-slate-300 font-bold font-mono">
              <tr>
                <td className="py-2 px-2 font-sans" colSpan={2}>Grand Total ({rows.length} vch)</td>
                <td colSpan={100} className="py-2 px-2 text-right">
                  Dr ₹{fmtInr(totals.debit)} | Cr ₹{fmtInr(totals.credit)}
                  {columnarConfig.showProfit ? ` | Profit ₹${fmtInr(totals.grossProfit)}` : ""}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    );
  }

  if (subReport === "outstandings") {
    const bills =
      outstandingsMode === "RECEIVABLE"
        ? ((data.billsReceivable as Array<Record<string, unknown>>) ?? [])
        : ((data.billsPayable as Array<Record<string, unknown>>) ?? []);
    const groupObj = (data.groupOutstandings as { sundryDebtors: Array<Record<string, unknown>>; sundryCreditors: Array<Record<string, unknown>> }) ?? { sundryDebtors: [], sundryCreditors: [] };
    const isGroupView = outstandingsMode === "DEBTORS_GROUP" || outstandingsMode === "CREDITORS_GROUP";
    const groupRows = outstandingsMode === "DEBTORS_GROUP" ? groupObj.sundryDebtors : groupObj.sundryCreditors;

    return (
      <div className="space-y-3">
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {[
            { id: "RECEIVABLE", label: "Bills Receivable" },
            { id: "PAYABLE", label: "Bills Payable" },
            { id: "DEBTORS_GROUP", label: "Group: Sundry Debtors (Gross Dr/Cr)" },
            { id: "CREDITORS_GROUP", label: "Group: Sundry Creditors (Gross Dr/Cr)" },
          ].map((btn) => (
            <button
              key={btn.id}
              type="button"
              onClick={() => onChangeOutstandingsMode(btn.id as typeof outstandingsMode)}
              className={`rounded-lg px-3 py-1.5 font-semibold border ${outstandingsMode === btn.id ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white text-slate-700 border-slate-300"}`}
            >
              {btn.label}
            </button>
          ))}
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200">
          {isGroupView ? (
            <table className="w-full text-xs">
              <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                <tr>
                  <th className="py-2 px-3 text-left">Particulars ({outstandingsMode === "DEBTORS_GROUP" ? "Sundry Debtors" : "Sundry Creditors"})</th>
                  <th className="py-2 px-3 text-right">Pending Bills Debit (₹)</th>
                  <th className="py-2 px-3 text-right">Pending Bills Credit (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {groupRows.map((g, i) => (
                  <tr key={i} className="hover:bg-slate-50 cursor-pointer" onClick={() => onDrillLedger(String(g.partyName))}>
                    <td className="py-2 px-3 font-sans font-semibold text-slate-900">{String(g.partyName)}</td>
                    <td className="py-2 px-3 text-right text-emerald-700">{Number(g.debit) > 0 ? fmtInr(Number(g.debit)) : "—"}</td>
                    <td className="py-2 px-3 text-right text-rose-700">{Number(g.credit) > 0 ? fmtInr(Number(g.credit)) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-xs">
              <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                <tr>
                  <th className="py-2 px-3 text-left">Date</th>
                  <th className="py-2 px-3 text-left">Ref. No.</th>
                  <th className="py-2 px-3 text-left">Party Name</th>
                  <th className="py-2 px-3 text-right">Pending Amount (₹)</th>
                  <th className="py-2 px-3 text-left">Due On</th>
                  <th className="py-2 px-3 text-right">Overdue Days</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {bills.map((b) => (
                  <tr key={String(b.voucherId)} onClick={() => onOpenVoucher(String(b.voucherId))} className="hover:bg-indigo-50/50 cursor-pointer">
                    <td className="py-2 px-3">{String(b.date)}</td>
                    <td className="py-2 px-3">{String(b.refNo)}</td>
                    <td className="py-2 px-3 font-sans font-semibold text-slate-900">{String(b.partyName)}</td>
                    <td className="py-2 px-3 text-right font-bold">{fmtInr(Number(b.pendingAmount))}</td>
                    <td className="py-2 px-3">{String(b.dueOn)}</td>
                    <td className={`py-2 px-3 text-right font-bold ${Number(b.overdueDays) > 45 ? "text-rose-700" : "text-slate-700"}`}>{String(b.overdueDays)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    );
  }

  if (subReport === "statistics") {
    const vRows = (data.typesOfVouchers as Array<{ voucherType: string; total: number; cancelled: number; optional: number }>) ?? [];
    const aRows = (data.typesOfAccounts as Array<{ key: string; label: string; count: number; records: Array<{ name: string; sub: string }> }>) ?? [];
    const selectedAcc = aRows.find((a) => a.key === selectedStatAccountKey);

    return (
      <div className="space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border border-slate-200 overflow-x-auto">
            <div className="px-3 py-2 bg-slate-100 font-bold text-slate-800 text-xs flex justify-between">
              <span>Types of Vouchers (Click to Drill Down)</span>
              <span className="font-mono">{String(data.totalVouchers || 0)} ({String(data.totalCancelled || 0)} cancelled)</span>
            </div>
            <table className="w-full text-xs">
              <tbody className="divide-y divide-slate-100">
                {vRows.map((vr) => (
                  <tr key={vr.voucherType} onClick={() => onDrillStatType(vr.voucherType)} className="hover:bg-indigo-50/60 cursor-pointer">
                    <td className="py-1.5 px-3 font-semibold text-slate-800">{vr.voucherType}</td>
                    <td className="py-1.5 px-3 text-right font-mono font-bold">{vr.total}</td>
                    <td className="py-1.5 px-3 text-right font-mono text-rose-600 text-[10px]">
                      {vr.cancelled > 0 ? `(${vr.cancelled} cancelled)` : ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="rounded-xl border border-slate-200 overflow-x-auto">
            <div className="px-3 py-2 bg-slate-100 font-bold text-slate-800 text-xs">Types of Accounts &amp; Masters (Click to Inspect)</div>
            <table className="w-full text-xs">
              <tbody className="divide-y divide-slate-100">
                {aRows.map((ar) => (
                  <tr
                    key={ar.key}
                    onClick={() => setSelectedStatAccountKey(selectedStatAccountKey === ar.key ? null : ar.key)}
                    className={`cursor-pointer hover:bg-indigo-50/60 ${selectedStatAccountKey === ar.key ? "bg-indigo-50" : ""}`}
                  >
                    <td className="py-2 px-3 font-semibold text-slate-800">{ar.label}</td>
                    <td className="py-2 px-3 text-right font-mono font-bold text-[#4c3cce]">{ar.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {selectedAcc && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-3 space-y-2 text-xs">
            <div className="font-bold text-slate-900">Drill-Down: {selectedAcc.label} ({selectedAcc.records.length})</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 max-h-56 overflow-y-auto">
              {selectedAcc.records.slice(0, 120).map((rec, i) => (
                <div key={i} className="rounded border border-slate-200 bg-white px-2 py-1">
                  <div className="font-semibold truncate">{rec.name}</div>
                  <div className="text-[10px] text-slate-500 truncate">{rec.sub}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  // Account Books (Cash/Bank Summary, Ledgers, Group Summary) — instant 0ms fuzzy search
  const rawCashBank = (data.cashBankSummary as Array<Record<string, unknown>>) ?? [];
  const rawGroups = (data.groups as Array<Record<string, unknown>>) ?? [];
  const rawLedgers = (data.ledgers as Array<{ id: string; name: string; groupName: string }>) ?? [];
  const selLedger = data.selectedLedger as { name: string; openingBalance: number; currentDr: number; currentCr: number; closingBalance: number } | undefined;
  const selVchs = (data.selectedLedgerVouchers as Array<Record<string, unknown>>) ?? [];
  const abQuery = searchQuery.trim();
  const abActive = abQuery.length > 0;
  const rankFuzzy = <T,>(arr: T[], p: (x: T) => string, s: (x: T) => string): T[] => {
    if (!abActive) return arr;
    return arr
      .map((item) => ({ item, score: fuzzyScoreText(abQuery, p(item), s(item)) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || p(a.item).localeCompare(p(b.item)))
      .map((x) => x.item);
  };
  const cashBank = rankFuzzy(rawCashBank, (cb) => String(cb.name || ""), (cb) => String(cb.groupName || ""));
  const groups = rankFuzzy(rawGroups, (g) => String(g.groupName || ""), () => "");
  const ledgers = abActive
    ? rankFuzzy(rawLedgers, (l) => l.name, (l) => l.groupName)
    : [...rawLedgers].sort((a, b) => a.name.localeCompare(b.name));
  const visibleLedgers = ledgers.slice(0, 150);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <div className="rounded-xl border border-slate-200 p-3 space-y-1.5 max-h-72 overflow-y-auto">
          <div className="font-bold text-slate-800">Cash / Bank Summary ({cashBank.length})</div>
          {cashBank.length === 0 ? (
            <div className="py-4 text-center text-slate-400">No matching Cash / Bank ledgers.</div>
          ) : (
            cashBank.slice(0, 100).map((cb) => (
              <div
                key={String(cb.accountId)}
                onClick={() => onDrillLedger(String(cb.name), String(cb.accountId))}
                className="flex justify-between items-center py-1 border-b border-slate-100 cursor-pointer hover:text-[#4c3cce]"
              >
                <span className="truncate font-semibold">{String(cb.name)}</span>
                <span className="font-mono font-bold whitespace-nowrap ml-2">₹{fmtInr(Number(cb.closing))} {String(cb.closingType)}</span>
              </div>
            ))
          )}
        </div>
        <div className="rounded-xl border border-slate-200 p-3 space-y-1 max-h-72 overflow-y-auto">
          <div className="font-bold text-slate-800">Account Groups ({groups.length})</div>
          {groups.length === 0 ? (
            <div className="py-4 text-center text-slate-400">No matching groups.</div>
          ) : (
            groups.map((g) => (
              <div
                key={String(g.groupName)}
                onClick={() => onDrillGroup(String(g.groupName))}
                className="flex justify-between py-1 border-b border-slate-100 cursor-pointer hover:text-[#4c3cce]"
              >
                <span className="truncate">{String(g.groupName)}</span>
                <span className="font-mono">{String(g.ledgerCount)}</span>
              </div>
            ))
          )}
        </div>
        <div className="rounded-xl border border-slate-200 p-3 space-y-1 max-h-72 overflow-y-auto">
          <div className="font-bold text-slate-800">
            Select Ledger ({ledgers.length}{abActive ? ` of ${rawLedgers.length}` : ""})
          </div>
          {visibleLedgers.length === 0 ? (
            <div className="py-4 text-center text-slate-400">
              No ledgers match &ldquo;{searchQuery}&rdquo;.
            </div>
          ) : (
            <>
              {visibleLedgers.map((l) => (
                <div
                  key={l.id}
                  onClick={() => onDrillLedger(l.name, l.id)}
                  className="py-1 border-b border-slate-100 cursor-pointer hover:text-[#4c3cce] truncate"
                >
                  <span className="font-semibold">{l.name}</span> <span className="text-[10px] text-slate-500">• {l.groupName}</span>
                </div>
              ))}
              {ledgers.length > visibleLedgers.length && (
                <div className="pt-1.5 text-[10px] text-amber-700 font-medium">
                  Showing first {visibleLedgers.length} of {ledgers.length} — keep typing to narrow.
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {selLedger?.name && (
        <div className="rounded-xl border border-indigo-200 overflow-hidden bg-white shadow-xs">
          <div className="px-3.5 py-2.5 bg-indigo-50/80 border-b border-indigo-100 flex flex-wrap justify-between items-center gap-2 text-xs">
            <span className="font-bold text-slate-900 text-[13px]">Ledger Vouchers — {selLedger.name}</span>
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
              <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-slate-700">Open: <strong>₹{fmtInr(selLedger.openingBalance)}</strong></span>
              <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-emerald-900">Dr: <strong>₹{fmtInr(selLedger.currentDr)}</strong></span>
              <span className="rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-rose-900">Cr: <strong>₹{fmtInr(selLedger.currentCr)}</strong></span>
              <span className="rounded-md border border-indigo-300 bg-indigo-100 px-2 py-0.5 text-indigo-950">Close: <strong>₹{fmtInr(selLedger.closingBalance)} {selLedger.closingBalance >= 0 ? "Dr" : "Cr"}</strong></span>
            </div>
          </div>
          {rowActionErr && (
            <div className="px-3 py-1.5 bg-rose-50 border-b border-rose-200 text-[11px] text-rose-800 flex items-center justify-between">
              <span>{rowActionErr}</span>
              <button type="button" onClick={() => setRowActionErr(null)} className="font-bold">×</button>
            </div>
          )}
          <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 sticky top-0">
              <tr>
                <th className="py-1.5 px-3 text-left">Date</th>
                <th className="py-1.5 px-3 text-left">Particulars</th>
                <th className="py-1.5 px-3 text-left">Vch Type</th>
                <th className="py-1.5 px-3 text-left">Vch No.</th>
                <th className="py-1.5 px-3 text-right">Debit</th>
                <th className="py-1.5 px-3 text-right">Credit</th>
                <th className="py-1.5 px-3 text-right">Running Bal</th>
                {tenantId && <th className="py-1.5 px-2 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono">
              {selVchs.map((sv, i) => {
                const svId = String(sv.voucherId);
                return (
                <tr key={i} onClick={() => onOpenVoucher(svId)} className="hover:bg-indigo-50/40 cursor-pointer">
                  <td className="py-1.5 px-3">{String(sv.postingDate)}</td>
                  <td className="py-1.5 px-3 font-sans font-semibold">{String(sv.particulars)}</td>
                  <td className="py-1.5 px-3">{String(sv.voucherType)}</td>
                  <td className="py-1.5 px-3">{String(sv.voucherNumber)}</td>
                  <td className="py-1.5 px-3 text-right">{Number(sv.debit) > 0 ? fmtInr(Number(sv.debit)) : "—"}</td>
                  <td className="py-1.5 px-3 text-right">{Number(sv.credit) > 0 ? fmtInr(Number(sv.credit)) : "—"}</td>
                  <td className="py-1.5 px-3 text-right font-bold">{fmtInr(Number(sv.runningBalance))} {Number(sv.runningBalance) >= 0 ? "Dr" : "Cr"}</td>
                  {tenantId && (
                    <td className="py-1.5 px-2 text-right whitespace-nowrap font-sans" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1">
                        {sv.status !== "CANCELLED" && (
                          <button
                            type="button"
                            disabled={rowBusyId === svId}
                            onClick={() => void handleRowAction("cancel", svId, String(sv.voucherNumber || ""))}
                            className="rounded border border-orange-300 bg-orange-50 px-1.5 py-0.5 text-[10px] font-semibold text-orange-900 hover:bg-orange-100 disabled:opacity-40"
                          >
                            Cancel
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={rowBusyId === svId}
                          onClick={() => void handleRowAction("delete", svId, String(sv.voucherNumber || ""))}
                          className="rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-40"
                        >
                          Del
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </div>
      )}
    </div>
  );
}
