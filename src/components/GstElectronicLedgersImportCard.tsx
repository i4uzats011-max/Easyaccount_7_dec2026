"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  CloudDownload,
  Download,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react";
import {
  parsePortalLedgerBalances,
  type GstElectronicLedgerType,
  type GstImportedLedgerEntry,
  type GstMonthlyPortalSnapshot,
  type GstTaxHeadMatrix,
} from "@/lib/gst-portal-hub";
import {
  clampMmYyyyToCurrentIst,
  currentIstMmYyyy,
  type BooksMonthly3bSummary,
} from "@/lib/gst-summary-recon";
import { csvSafeCell } from "@/lib/csv-safe";

export interface Gstr3bLite {
  retPeriod: string;
  fetchedAt?: string;
  sha256?: string;
  outwardTaxable: number;
  outwardIgst?: number;
  outwardCgst?: number;
  outwardSgst?: number;
  outwardTaxTotal: number;
  rcmTaxTotal?: number;
  itcAvlImpgIgst?: number;
  itcRevTotal?: number;
  itcNetIgst?: number;
  itcNetCgst?: number;
  itcNetSgst?: number;
  itcNetTotal: number;
  taxPaidItcTotal: number;
  taxPaidCashTotal: number;
}

interface GstElectronicLedgersImportCardProps {
  tenantId: string;
  entityId: string;
  activePeriod: string;
  gstr3bSummaries: Gstr3bLite[];
  booksMonthlySummary?: BooksMonthly3bSummary[];
  cachedGstr3bCount?: number;
  defaultFocus?: "OVERVIEW" | GstElectronicLedgerType;
  onCallGsp?: (action: string, extra?: Record<string, unknown>) => Promise<unknown>;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

type WorkbenchTab = "OVERVIEW" | GstElectronicLedgerType | "ENTRIES";

const LEDGER_SPECS: Array<{
  type: GstElectronicLedgerType;
  label: string;
  short: string;
  form: string;
  matchDesc: string;
  btnCls: string;
  badgeCls: string;
}> = [
  {
    type: "CREDIT",
    label: "Credit Ledger",
    short: "Credit",
    form: "PMT-02",
    matchDesc: "Books ITC ↔ GSTR-3B 4C Net ITC ↔ Imported Credit Ledger",
    btnCls: "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100",
    badgeCls: "bg-emerald-100 text-emerald-900 border-emerald-300",
  },
  {
    type: "CASH",
    label: "Cash Ledger",
    short: "Cash",
    form: "PMT-05",
    matchDesc: "GSTR-3B 6.1 Paid in Cash ↔ Imported Cash Ledger",
    btnCls: "border-sky-300 bg-sky-50 text-sky-900 hover:bg-sky-100",
    badgeCls: "bg-sky-100 text-sky-900 border-sky-300",
  },
  {
    type: "LIABILITY",
    label: "Liability Register",
    short: "Liability",
    form: "PMT-01",
    matchDesc: "Books Output Tax ↔ GSTR-3B 3.1 Output Tax ↔ Imported Liability Register",
    btnCls: "border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100",
    badgeCls: "bg-amber-100 text-amber-950 border-amber-300",
  },
  {
    type: "REVERSAL",
    label: "Reversal / Reclaim",
    short: "Reversal",
    form: "4B2 / 4D1",
    matchDesc: "GSTR-3B 4B ITC Reversed ↔ Imported Reversal / Reclaim Statement",
    btnCls: "border-purple-300 bg-purple-50 text-purple-900 hover:bg-purple-100",
    badgeCls: "bg-purple-100 text-purple-900 border-purple-300",
  },
  {
    type: "RCM",
    label: "RCM Statement",
    short: "RCM",
    form: "Sec 9(3)",
    matchDesc: "Books RCM Tax ↔ GSTR-3B 3.1(d) RCM ↔ Imported RCM Statement",
    btnCls: "border-indigo-300 bg-indigo-50 text-indigo-900 hover:bg-indigo-100",
    badgeCls: "bg-indigo-100 text-indigo-900 border-indigo-300",
  },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtPeriod(p: string): string {
  if (!/^(0[1-9]|1[0-2])\d{4}$/.test(p)) return p;
  return `${MONTHS[Number(p.slice(0, 2)) - 1]} ${p.slice(2)}`;
}

function headSum(h?: GstTaxHeadMatrix): number {
  if (!h) return 0;
  return Number(((h.igst || 0) + (h.cgst || 0) + (h.sgst || 0) + (h.cess || 0)).toFixed(2));
}

function fmtInr(n: number) {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function StatusPill({
  kind,
  text,
}: {
  kind: "OK" | "WARN" | "DIFF" | "PENDING";
  text: string;
}) {
  const cls =
    kind === "OK"
      ? "bg-emerald-100 border-emerald-300 text-emerald-900"
      : kind === "DIFF"
        ? "bg-rose-100 border-rose-300 text-rose-900"
        : kind === "WARN"
          ? "bg-amber-100 border-amber-300 text-amber-950"
          : "bg-slate-100 border-slate-300 text-slate-600";
  return (
    <span className={`inline-flex items-center gap-0.5 rounded-full border px-2 py-0.5 text-[9.5px] font-bold whitespace-nowrap ${cls}`}>
      {kind === "OK" && <CheckCircle2 className="h-2.5 w-2.5" />}
      {text}
    </span>
  );
}

export function GstElectronicLedgersImportCard({
  tenantId,
  entityId,
  activePeriod,
  gstr3bSummaries,
  booksMonthlySummary = [],
  cachedGstr3bCount = 0,
  defaultFocus = "OVERVIEW",
  onCallGsp,
  onStatus,
  onError,
}: GstElectronicLedgersImportCardProps) {
  const maxPeriod = useMemo(() => currentIstMmYyyy(), []);
  const [snapshots, setSnapshots] = useState<GstMonthlyPortalSnapshot[]>([]);
  const [entries, setEntries] = useState<GstImportedLedgerEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyType, setBusyType] = useState<GstElectronicLedgerType | null>(null);
  const [fetchBusy, setFetchBusy] = useState<string | null>(null);
  const [fetchHint, setFetchHint] = useState<string | null>(null);
  const [tab, setTab] = useState<WorkbenchTab>(defaultFocus);
  const [periodInput, setPeriodInput] = useState(() => clampMmYyyyToCurrentIst(activePeriod));
  const [entryFilter, setEntryFilter] = useState<GstElectronicLedgerType | "ALL">("ALL");
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // Never allow future period like 032027 into the default import input
  useEffect(() => {
    setPeriodInput(clampMmYyyyToCurrentIst(activePeriod));
  }, [activePeriod]);

  const loadHub = useCallback(async () => {
    if (!tenantId || !entityId) return;
    setLoading(true);
    try {
      const res = await fetch(
        `/api/gst/portal-hub?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(entityId)}`,
        { cache: "no-store" }
      );
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.store) {
        setSnapshots(Array.isArray(j.store.ledgerSnapshots) ? j.store.ledgerSnapshots : []);
        setEntries(Array.isArray(j.store.ledgerEntries) ? j.store.ledgerEntries : []);
      }
    } catch {
      // non-blocking
    } finally {
      setLoading(false);
    }
  }, [tenantId, entityId]);

  useEffect(() => {
    void loadHub();
  }, [loadHub]);

  async function handleFileSelect(ledgerType: GstElectronicLedgerType, file: File) {
    const safePeriod = clampMmYyyyToCurrentIst(periodInput);
    setBusyType(ledgerType);
    onError(null);
    try {
      const text = await file.text();
      const res = await fetch("/api/gst/portal-hub", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "import_electronic_ledger",
          tenantId,
          entityId,
          ledgerType,
          period: safePeriod,
          fileName: file.name,
          fileText: text,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `Failed to import ${ledgerType} ledger`);
      if (j.store) {
        setSnapshots(Array.isArray(j.store.ledgerSnapshots) ? j.store.ledgerSnapshots : []);
        setEntries(Array.isArray(j.store.ledgerEntries) ? j.store.ledgerEntries : []);
      }
      setTab(ledgerType);
      onStatus(
        `Imported ${j.importedCount} ${ledgerType} ledger row(s) for ${j.period} (₹${fmtInr(headSum(j.summaryMatrix))}) ✓`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Ledger import failed");
    } finally {
      setBusyType(null);
    }
  }

  async function handleFetchLedgerFromPortal(target: "LIVE_CASH_CREDIT" | GstElectronicLedgerType) {
    if (!onCallGsp) {
      onError("Live GSP Fetch handler not connected.");
      return;
    }
    const safePeriod = clampMmYyyyToCurrentIst(periodInput);
    const fyStart = Number(safePeriod.slice(0, 2)) >= 4 ? Number(safePeriod.slice(2)) : Number(safePeriod.slice(2)) - 1;
    const fy = `${fyStart}-${String((fyStart + 1) % 100).padStart(2, "0")}`;
    setFetchBusy(target);
    setFetchHint(null);
    onError(null);
    try {
      const actionMap: Record<GstElectronicLedgerType, string> = {
        CREDIT: "gst_ledgers_fetch",
        CASH: "gst_ledgers_fetch",
        LIABILITY: "gst_liability_ledger_fetch",
        REVERSAL: "gst_reversal_ledger_fetch",
        RCM: "gst_rcm_ledger_fetch",
      };
      const act = target === "LIVE_CASH_CREDIT" ? "gst_ledgers_fetch" : actionMap[target];
      const res = (await onCallGsp(act, { retPeriod: safePeriod, fy, _wantErrorDetail: true })) as Record<string, unknown> | null | undefined;
      if (!res || typeof res.__gspError === "string") {
        throw new Error(typeof res?.__gspError === "string" ? res.__gspError : "Live Portal Fetch failed — verify OTP session.");
      }
      if (res.providerUnsupported === true) {
        const msg = String(
          res.note ||
            `GSP API does not expose ${target} ledger statement directly — download CSV/JSON from GST Portal (${String(res.portalPath || "Services → Ledgers")}) and click Import.`
        );
        setFetchHint(msg);
        onStatus(msg);
        return;
      }
      const gsp = (res.gspResponse && typeof res.gspResponse === "object" ? res.gspResponse : res) as Record<string, unknown>;
      const rawLedg = gsp.cashAndCreditLedgers ?? gsp;
      const parsed = parsePortalLedgerBalances(rawLedg);
      if (!parsed) {
        const statusHint = gsp.ledgersHttpStatus ? ` (HTTP ${String(gsp.ledgersHttpStatus)})` : "";
        setFetchHint(`Live API responded${statusHint}, but no Credit/Cash balance fields were returned (check active GST Portal OTP session or import CSV/JSON).`);
        return;
      }
      const saveRes = await fetch("/api/gst/portal-hub", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_ledger_snapshot",
          tenantId,
          entityId,
          snapshot: {
            period: safePeriod,
            credit: parsed.credit,
            cash: parsed.cash,
            liability: { igst: parsed.liabilityTotal, cgst: 0, sgst: 0, cess: 0 },
            portalSource: "GSP_API",
            notes: `${parsed.sourceLabel} fetched live`,
          },
        }),
      });
      const sj = await saveRes.json().catch(() => ({}));
      if (saveRes.ok && sj.store) {
        setSnapshots(Array.isArray(sj.store.ledgerSnapshots) ? sj.store.ledgerSnapshots : []);
        setEntries(Array.isArray(sj.store.ledgerEntries) ? sj.store.ledgerEntries : []);
      }
      setTab(target === "CASH" ? "CASH" : "CREDIT");
      const credTot = headSum(parsed.credit);
      const cashTot = headSum(parsed.cash);
      onStatus(`Live Portal Ledgers fetched & saved for ${safePeriod}: Credit ₹${fmtInr(credTot)} • Cash ₹${fmtInr(cashTot)} ✓`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Live Portal ledger fetch failed");
    } finally {
      setFetchBusy(null);
    }
  }

  async function handleDeleteLedgerPeriod(ledgerType: GstElectronicLedgerType, period: string) {
    setBusyType(ledgerType);
    try {
      const res = await fetch("/api/gst/portal-hub", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_electronic_ledger_period", tenantId, entityId, ledgerType, period }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.store) {
        setSnapshots(Array.isArray(j.store.ledgerSnapshots) ? j.store.ledgerSnapshots : []);
        setEntries(Array.isArray(j.store.ledgerEntries) ? j.store.ledgerEntries : []);
        onStatus(`Cleared ${ledgerType} ledger import for ${period}.`);
      }
    } finally {
      setBusyType(null);
    }
  }

  // Union of ALL periods across Imported Ledgers + Filed GSTR-3B + Books Monthly Summary (never shows empty View (0) when 3B/Books exist!)
  const matrixRows = useMemo(() => {
    const snapMap = new Map(snapshots.map((s) => [s.period, s]));
    const g3bMap = new Map(gstr3bSummaries.map((s) => [s.retPeriod, s]));
    const booksMap = new Map(booksMonthlySummary.map((b) => [b.period, b]));
    const periods = new Set<string>();
    for (const s of snapshots) periods.add(s.period);
    for (const g of gstr3bSummaries) periods.add(g.retPeriod);
    for (const b of booksMonthlySummary) periods.add(b.period);

    return Array.from(periods)
      .filter((p) => /^(0[1-9]|1[0-2])\d{4}$/.test(p))
      .sort((a, b) => (b.slice(2) + b.slice(0, 2)).localeCompare(a.slice(2) + a.slice(0, 2)))
      .map((p) => {
        const snap = snapMap.get(p);
        const g3b = g3bMap.get(p);
        const books = booksMap.get(p);
        const credImp = headSum(snap?.credit);
        const cashImp = headSum(snap?.cash);
        const liabImp = headSum(snap?.liability);
        const revImp = headSum(snap?.reversal);
        const rcmImp = headSum(snap?.rcm);

        const has3b = Boolean(g3b);
        const hasBooks = Boolean(books);
        const bOut = books?.outwardTaxTotal ?? 0;
        const bItc = books?.itcTotal ?? 0;
        const bRcm = books?.rcmTaxTotal ?? 0;
        const g3bOut = g3b?.outwardTaxTotal ?? 0;
        const g3bItc = g3b?.itcNetTotal ?? 0;
        const g3bImpg = g3b?.itcAvlImpgIgst ?? 0;
        const g3bCash = g3b?.taxPaidCashTotal ?? 0;
        const g3bItcPaid = g3b?.taxPaidItcTotal ?? 0;
        const g3bRev = g3b?.itcRevTotal ?? 0;
        const g3bRcm = g3b?.rcmTaxTotal ?? 0;

        return {
          period: p,
          has3b,
          hasBooks,
          hasImpCredit: credImp > 0,
          hasImpCash: cashImp > 0,
          hasImpLiab: liabImp > 0,
          hasImpRev: revImp > 0,
          hasImpRcm: rcmImp > 0,
          sha256: g3b?.sha256 || "",
          bOut,
          bItc,
          bRcm,
          g3bOutable: g3b?.outwardTaxable ?? 0,
          g3bOut,
          g3bItc,
          g3bImpg,
          g3bCash,
          g3bItcPaid,
          g3bRev,
          g3bRcm,
          credImp,
          cashImp,
          liabImp,
          revImp,
          rcmImp,
          outDiffBooks3b: Number((bOut - g3bOut).toFixed(2)),
          itcDiffBooks3b: Number((bItc - g3bItc).toFixed(2)),
          outDiffImp3b: Number((liabImp - g3bOut).toFixed(2)),
          credDiffImp3b: Number((credImp - g3bItc).toFixed(2)),
          cashDiffImp3b: Number((cashImp - g3bCash).toFixed(2)),
          revDiffImp3b: Number((revImp - g3bRev).toFixed(2)),
          rcmDiffImp3b: Number((rcmImp - g3bRcm).toFixed(2)),
        };
      });
  }, [snapshots, gstr3bSummaries, booksMonthlySummary]);

  const kpis = useMemo(() => {
    const out3b = matrixRows.reduce((s, r) => s + r.g3bOut, 0);
    const outBooks = matrixRows.reduce((s, r) => s + r.bOut, 0);
    const itc3b = matrixRows.reduce((s, r) => s + r.g3bItc, 0);
    const itcBooks = matrixRows.reduce((s, r) => s + r.bItc, 0);
    const cash3b = matrixRows.reduce((s, r) => s + r.g3bCash, 0);
    const impCred = matrixRows.reduce((s, r) => s + r.credImp, 0);
    const impCash = matrixRows.reduce((s, r) => s + r.cashImp, 0);
    const impLiab = matrixRows.reduce((s, r) => s + r.liabImp, 0);
    const impRev = matrixRows.reduce((s, r) => s + r.revImp, 0);
    const impRcm = matrixRows.reduce((s, r) => s + r.rcmImp, 0);
    const rev3b = matrixRows.reduce((s, r) => s + r.g3bRev, 0);
    const rcm3b = matrixRows.reduce((s, r) => s + r.g3bRcm, 0);
    const rcmBooks = matrixRows.reduce((s, r) => s + r.bRcm, 0);
    return { out3b, outBooks, itc3b, itcBooks, cash3b, impCred, impCash, impLiab, impRev, impRcm, rev3b, rcm3b, rcmBooks };
  }, [matrixRows]);

  const filteredEntries = useMemo(
    () => (entryFilter === "ALL" ? entries : entries.filter((e) => e.ledgerType === entryFilter)),
    [entries, entryFilter]
  );

  function exportOverviewCsv() {
    const headers = [
      "Period",
      "Books Output Tax",
      "GSTR-3B 3.1 Output",
      "Books vs 3B Output Diff",
      "Imported Liability (PMT-01)",
      "Books ITC",
      "GSTR-3B 4C Net ITC",
      "Books vs 3B ITC Diff",
      "Imported Credit (PMT-02)",
      "GSTR-3B 6.1 Cash Paid",
      "Imported Cash (PMT-05)",
      "GSTR-3B 4B Reversal",
      "Imported Reversal",
      "Books RCM",
      "GSTR-3B 3.1(d) RCM",
      "Imported RCM",
    ];
    const lines = [
      headers.map(csvSafeCell).join(","),
      ...matrixRows.map((r) =>
        [
          r.period,
          r.bOut,
          r.g3bOut,
          r.outDiffBooks3b,
          r.liabImp,
          r.bItc,
          r.g3bItc,
          r.itcDiffBooks3b,
          r.credImp,
          r.g3bCash,
          r.cashImp,
          r.g3bRev,
          r.revImp,
          r.bRcm,
          r.g3bRcm,
          r.rcmImp,
        ]
          .map(csvSafeCell)
          .join(",")
      ),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `GST_3B_And_5Ledgers_Reconciliation.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const activeSpec = LEDGER_SPECS.find((s) => s.type === tab);

  return (
    <div className="bg-white border border-indigo-200 rounded-xl shadow-sm overflow-hidden text-xs">
      {/* Executive Dark Header */}
      <div className="bg-gradient-to-r from-[#1c1f2e] to-[#2e2a5c] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-bold text-sm flex flex-wrap items-center gap-2">
            <span>GSTR-3B &amp; 5 Electronic Ledgers Reconciliation Workbench</span>
            <span className="rounded-full bg-emerald-500/20 border border-emerald-400/40 px-2 py-0 text-[10px] font-semibold text-emerald-200">
              {matrixRows.length} month(s) • 3B Cached: {cachedGstr3bCount || gstr3bSummaries.length}
            </span>
          </div>
          <div className="text-[10.5px] text-indigo-200">
            End-to-end 3-way match: ERP Books ↔ Filed GSTR-3B ↔ Imported Portal Ledgers (Credit, Cash, Liability, Reversal &amp; RCM)
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="text-[10px] text-indigo-200">Import Period (≤ {fmtPeriod(maxPeriod)}):</label>
          <input
            value={periodInput}
            onChange={(e) => setPeriodInput(e.target.value.replace(/\D/g, "").slice(0, 6))}
            onBlur={() => setPeriodInput((p) => clampMmYyyyToCurrentIst(p))}
            placeholder={maxPeriod}
            title={`MMYYYY (capped at current month ${maxPeriod})`}
            className="w-20 rounded border border-white/25 bg-white/10 px-2 py-1 font-mono text-[11px] font-bold text-white"
          />
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadHub()}
            className="rounded border border-white/25 bg-white/10 hover:bg-white/20 px-2 py-1 text-white"
            title="Refresh Imported Ledgers"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
          {onCallGsp && (
            <button
              type="button"
              disabled={fetchBusy !== null}
              onClick={() => void handleFetchLedgerFromPortal("LIVE_CASH_CREDIT")}
              className="inline-flex items-center gap-1 rounded bg-emerald-500 hover:bg-emerald-400 px-2.5 py-1 text-[10.5px] font-bold text-slate-950 disabled:opacity-50"
              title="Fetch live Credit (PMT-02) & Cash (PMT-05) Ledger balances directly via GSP API (/v1/gstr3b/ledgers)"
            >
              <CloudDownload className={`h-3 w-3 ${fetchBusy === "LIVE_CASH_CREDIT" ? "animate-pulse" : ""}`} />
              {fetchBusy === "LIVE_CASH_CREDIT" ? "Fetching..." : "Fetch Live Ledgers"}
            </button>
          )}
          <button
            type="button"
            onClick={exportOverviewCsv}
            className="inline-flex items-center gap-1 rounded border border-white/25 bg-white/10 hover:bg-white/20 px-2 py-1 text-[10.5px] font-semibold text-white"
          >
            <Download className="h-3 w-3" /> CSV
          </button>
        </div>
      </div>

      {/* Unified Tab Strip */}
      <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setTab("OVERVIEW")}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold border ${tab === "OVERVIEW" ? "bg-[#1c1f2e] text-white border-[#1c1f2e]" : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"}`}
          >
            Overview ({matrixRows.length})
          </button>
          {LEDGER_SPECS.map((s) => {
            const cnt = entries.filter((e) => e.ledgerType === s.type).length;
            return (
              <button
                key={s.type}
                type="button"
                onClick={() => setTab(s.type)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-bold border ${tab === s.type ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"}`}
              >
                {s.short} ({s.form}){cnt > 0 ? ` • ${cnt}` : ""}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setTab("ENTRIES")}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold border ${tab === "ENTRIES" ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"}`}
          >
            Entries Log ({entries.length})
          </button>
        </div>

        {/* Hidden file inputs for all 5 ledgers */}
        {LEDGER_SPECS.map((spec) => (
          <input
            key={spec.type}
            ref={(el) => {
              fileRefs.current[spec.type] = el;
            }}
            type="file"
            accept=".csv,.tsv,.json,.txt"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void handleFileSelect(spec.type, f);
            }}
          />
        ))}
      </div>

      {/* Quick Import Action Bar (compact, all 5 ledgers one click away) */}
      <div className="px-3.5 py-2 bg-indigo-50/40 border-b border-slate-200 flex flex-wrap items-center gap-1.5">
        <span className="text-[10px] font-bold uppercase text-slate-500 mr-1">Import GSTN CSV / JSON:</span>
        {LEDGER_SPECS.map((spec) => (
          <button
            key={spec.type}
            type="button"
            disabled={busyType !== null}
            onClick={() => fileRefs.current[spec.type]?.click()}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10.5px] font-bold transition disabled:opacity-50 ${spec.btnCls}`}
          >
            <Upload className="h-3 w-3" />
            {busyType === spec.type ? "Importing..." : `${spec.short} (${spec.form})`}
          </button>
        ))}
      </div>

      <div className="p-3.5 space-y-3">
        {fetchHint && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950">
            <strong>Portal Note:</strong> {fetchHint}
          </div>
        )}
        {/* Top 5-Ledger KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-2">
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 px-2.5 py-2">
            <div className="text-[9.5px] font-bold uppercase text-emerald-800">Credit (PMT-02)</div>
            <div className="font-mono font-extrabold text-[13px] text-slate-900">₹{fmtInr(kpis.impCred)}</div>
            <div className="text-[9.5px] font-mono text-slate-600">3B 4C: ₹{fmtInr(kpis.itc3b)}</div>
            <div className="text-[9.5px] font-mono text-slate-500">Books: ₹{fmtInr(kpis.itcBooks)}</div>
          </div>
          <div className="rounded-lg border border-sky-200 bg-sky-50/50 px-2.5 py-2">
            <div className="text-[9.5px] font-bold uppercase text-sky-800">Cash (PMT-05)</div>
            <div className="font-mono font-extrabold text-[13px] text-slate-900">₹{fmtInr(kpis.impCash)}</div>
            <div className="text-[9.5px] font-mono text-slate-600">3B 6.1: ₹{fmtInr(kpis.cash3b)}</div>
            <div className="text-[9.5px] text-slate-500">{kpis.impCash > 0 ? "Portal Imported" : "Pending CSV/JSON"}</div>
          </div>
          <div className="rounded-lg border border-amber-200 bg-amber-50/50 px-2.5 py-2">
            <div className="text-[9.5px] font-bold uppercase text-amber-900">Liability (PMT-01)</div>
            <div className="font-mono font-extrabold text-[13px] text-slate-900">₹{fmtInr(kpis.impLiab)}</div>
            <div className="text-[9.5px] font-mono text-slate-600">3B 3.1: ₹{fmtInr(kpis.out3b)}</div>
            <div className="text-[9.5px] font-mono text-slate-500">Books: ₹{fmtInr(kpis.outBooks)}</div>
          </div>
          <div className="rounded-lg border border-purple-200 bg-purple-50/50 px-2.5 py-2">
            <div className="text-[9.5px] font-bold uppercase text-purple-900">Reversal (4B2)</div>
            <div className="font-mono font-extrabold text-[13px] text-slate-900">₹{fmtInr(kpis.impRev)}</div>
            <div className="text-[9.5px] font-mono text-slate-600">3B 4B: ₹{fmtInr(kpis.rev3b)}</div>
            <div className="text-[9.5px] text-slate-500">{kpis.impRev > 0 ? "Portal Imported" : "Pending CSV/JSON"}</div>
          </div>
          <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 px-2.5 py-2">
            <div className="text-[9.5px] font-bold uppercase text-indigo-900">RCM (Sec 9(3))</div>
            <div className="font-mono font-extrabold text-[13px] text-slate-900">₹{fmtInr(kpis.impRcm)}</div>
            <div className="text-[9.5px] font-mono text-slate-600">3B 3.1(d): ₹{fmtInr(kpis.rcm3b)}</div>
            <div className="text-[9.5px] font-mono text-slate-500">Books: ₹{fmtInr(kpis.rcmBooks)}</div>
          </div>
        </div>

        {/* OVERVIEW: FULL 3-WAY MATRIX */}
        {tab === "OVERVIEW" && (
          <div className="overflow-x-auto max-h-80 rounded-lg border border-slate-200">
            <table className="w-full text-[11px] text-left">
              <thead className="bg-slate-50 text-[9.5px] uppercase text-slate-600 border-b border-slate-200 sticky top-0 z-10">
                <tr>
                  <th className="px-2.5 py-1.5">Period</th>
                  <th className="px-2 py-1.5 text-right">Books Out</th>
                  <th className="px-2 py-1.5 text-right text-sky-700">3B 3.1 Out</th>
                  <th className="px-2 py-1.5 text-right">Out Δ</th>
                  <th className="px-2 py-1.5 text-right">Books ITC</th>
                  <th className="px-2 py-1.5 text-right text-emerald-700">3B 4C ITC</th>
                  <th className="px-2 py-1.5 text-right">ITC Δ</th>
                  <th className="px-2 py-1.5 text-right text-amber-800">3B Cash</th>
                  <th className="px-2 py-1.5 text-right">5 Ledgers Imp.</th>
                  <th className="px-2.5 py-1.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {matrixRows.map((r) => {
                  const outOk = r.has3b && r.hasBooks && Math.abs(r.outDiffBooks3b) <= 10;
                  const itcOk = r.has3b && r.hasBooks && Math.abs(r.itcDiffBooks3b) <= 10;
                  const anyImp = r.hasImpCredit || r.hasImpCash || r.hasImpLiab || r.hasImpRev || r.hasImpRcm;
                  const kind = outOk && itcOk ? "OK" : r.has3b && r.hasBooks ? "DIFF" : anyImp ? "WARN" : "PENDING";
                  const label = outOk && itcOk
                    ? "Reconciled"
                    : r.has3b && r.hasBooks
                      ? "Books ≠ 3B"
                      : r.has3b
                        ? `3B Cached ${r.sha256.slice(0, 6)}`
                        : "Books Only";
                  return (
                    <tr key={r.period} className={`hover:bg-indigo-50/40 ${outOk && itcOk ? "bg-emerald-50/40" : ""}`}>
                      <td className="px-2.5 py-1.5 font-mono font-bold whitespace-nowrap">
                        {fmtPeriod(r.period)} <span className="text-[9.5px] text-slate-500">({r.period})</span>
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono">{r.hasBooks ? `₹${fmtInr(r.bOut)}` : "—"}</td>
                      <td className="px-2 py-1.5 text-right font-mono text-sky-800">{r.has3b ? `₹${fmtInr(r.g3bOut)}` : "—"}</td>
                      <td className={`px-2 py-1.5 text-right font-mono font-bold ${!r.has3b || !r.hasBooks ? "text-slate-400" : Math.abs(r.outDiffBooks3b) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                        {r.has3b && r.hasBooks ? `₹${fmtInr(r.outDiffBooks3b)}` : "—"}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono">{r.hasBooks ? `₹${fmtInr(r.bItc)}` : "—"}</td>
                      <td className="px-2 py-1.5 text-right font-mono text-emerald-800">{r.has3b ? `₹${fmtInr(r.g3bItc)}` : "—"}</td>
                      <td className={`px-2 py-1.5 text-right font-mono font-bold ${!r.has3b || !r.hasBooks ? "text-slate-400" : Math.abs(r.itcDiffBooks3b) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                        {r.has3b && r.hasBooks ? `₹${fmtInr(r.itcDiffBooks3b)}` : "—"}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono text-amber-800">{r.has3b ? `₹${fmtInr(r.g3bCash)}` : "—"}</td>
                      <td className="px-2 py-1.5 text-right font-mono text-[9.5px] whitespace-nowrap">
                        {anyImp ? (
                          <span className="text-indigo-900">
                            {[
                              r.hasImpCredit ? "Cr✓" : "",
                              r.hasImpCash ? "Ca✓" : "",
                              r.hasImpLiab ? "Li✓" : "",
                              r.hasImpRev ? "Rv✓" : "",
                              r.hasImpRcm ? "Rm✓" : "",
                            ]
                              .filter(Boolean)
                              .join(" ")}
                          </span>
                        ) : (
                          <span className="text-slate-400">Pending</span>
                        )}
                      </td>
                      <td className="px-2.5 py-1.5">
                        <StatusPill kind={kind} text={label} />
                      </td>
                    </tr>
                  );
                })}
                {matrixRows.length === 0 && (
                  <tr>
                    <td colSpan={10} className="px-3 py-5 text-center text-slate-500">
                      No Books, GSTR-3B, or imported ledger rows in the selected date range — try <strong>Load All Periods</strong> or upload a GSTN CSV/JSON file above.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* DEDICATED END-TO-END TABLE FOR EACH OF THE 5 ELECTRONIC LEDGERS */}
        {activeSpec && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <div>
                <div className="font-bold text-slate-900">
                  {activeSpec.label} ({activeSpec.form}) Reconciliation
                </div>
                <div className="text-[10.5px] text-slate-600">{activeSpec.matchDesc}</div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {onCallGsp && (
                  <button
                    type="button"
                    disabled={fetchBusy !== null}
                    onClick={() => void handleFetchLedgerFromPortal(activeSpec.type)}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-500 bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-[10.5px] font-bold text-white disabled:opacity-50"
                  >
                    <CloudDownload className="h-3 w-3" />
                    {fetchBusy === activeSpec.type ? "Fetching..." : `Fetch ${activeSpec.short} (API)`}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyType !== null}
                  onClick={() => fileRefs.current[activeSpec.type]?.click()}
                  className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[10.5px] font-bold ${activeSpec.btnCls}`}
                >
                  <Upload className="h-3 w-3" /> Import {activeSpec.form} CSV / JSON
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteLedgerPeriod(activeSpec.type, periodInput)}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-300 bg-rose-50 px-2 py-1 text-[10.5px] font-bold text-rose-800 hover:bg-rose-100"
                >
                  <Trash2 className="h-3 w-3" /> Clear {periodInput}
                </button>
              </div>
            </div>

            {activeSpec.type === "CREDIT" && (() => {
              const latestCredSnap = snapshots.find((s) => headSum(s.credit) > 0);
              const credHead = latestCredSnap?.credit ?? { igst: 0, cgst: 0, sgst: 0, cess: 0 };
              const totCredImp = headSum(credHead);
              return (
                <div className="rounded-lg border border-emerald-300 bg-emerald-50/50 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-emerald-950">
                      Direct Electronic Credit Ledger (PMT-02) Reconciliation Bridge
                    </div>
                    <span className="font-mono text-[10px] text-emerald-800">
                      {latestCredSnap
                        ? `Source: ${latestCredSnap.portalSource} (${latestCredSnap.period})`
                        : "Fetch Live or Import PMT-02 CSV/JSON to compare IGST/CGST/SGST"}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px] font-mono">
                    <div className="rounded border border-white bg-white/90 px-2.5 py-1.5">
                      <div className="text-[9.5px] text-slate-500 font-sans uppercase font-bold">1. ERP Books ITC</div>
                      <div className="font-bold text-slate-900">₹{fmtInr(kpis.itcBooks)}</div>
                    </div>
                    <div className="rounded border border-white bg-white/90 px-2.5 py-1.5">
                      <div className="text-[9.5px] text-sky-700 font-sans uppercase font-bold">2. GSTR-3B (4C Net)</div>
                      <div className="font-bold text-sky-900">₹{fmtInr(kpis.itc3b)}</div>
                    </div>
                    <div className="rounded border border-emerald-200 bg-white px-2.5 py-1.5">
                      <div className="text-[9.5px] text-emerald-700 font-sans uppercase font-bold">3. PMT-02 Balance</div>
                      <div className="font-bold text-emerald-900">₹{fmtInr(totCredImp)}</div>
                      {totCredImp > 0 && (
                        <div className="text-[9px] text-slate-600">
                          I: ₹{fmtInr(credHead.igst)} • C: ₹{fmtInr(credHead.cgst)} • S: ₹{fmtInr(credHead.sgst)}
                        </div>
                      )}
                    </div>
                    <div className="rounded border border-amber-200 bg-amber-50/70 px-2.5 py-1.5">
                      <div className="text-[9.5px] text-amber-900 font-sans uppercase font-bold">4. Books − 3B Δ</div>
                      <div className={`font-bold ${Math.abs(kpis.itcBooks - kpis.itc3b) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                        ₹{fmtInr(kpis.itcBooks - kpis.itc3b)}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

            <div className="overflow-x-auto max-h-72 rounded-lg border border-slate-200">
              <table className="w-full text-[11px] text-left">
                <thead className="bg-slate-50 text-[9.5px] uppercase text-slate-600 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-2.5 py-1.5">Period</th>
                    <th className="px-2.5 py-1.5 text-right">ERP Books</th>
                    <th className="px-2.5 py-1.5 text-right text-sky-700">Filed GSTR-3B</th>
                    <th className="px-2.5 py-1.5 text-right text-indigo-800">Imported {activeSpec.form}</th>
                    <th className="px-2.5 py-1.5 text-right">Diff (Portal − 3B)</th>
                    <th className="px-2.5 py-1.5 text-right">Diff (3B − Books)</th>
                    <th className="px-2.5 py-1.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {matrixRows.map((r) => {
                    const t = activeSpec.type;
                    const booksVal = t === "CREDIT" ? r.bItc : t === "LIABILITY" ? r.bOut : t === "RCM" ? r.bRcm : null;
                    const g3bVal =
                      t === "CREDIT"
                        ? r.g3bItc
                        : t === "CASH"
                          ? r.g3bCash
                          : t === "LIABILITY"
                            ? r.g3bOut
                            : t === "REVERSAL"
                              ? r.g3bRev
                              : r.g3bRcm;
                    const impVal =
                      t === "CREDIT"
                        ? r.credImp
                        : t === "CASH"
                          ? r.cashImp
                          : t === "LIABILITY"
                            ? r.liabImp
                            : t === "REVERSAL"
                              ? r.revImp
                              : r.rcmImp;
                    const hasImp = impVal > 0;
                    const diffPortal3b = hasImp && r.has3b ? Number((impVal - g3bVal).toFixed(2)) : null;
                    const diff3bBooks = booksVal !== null && r.has3b && r.hasBooks ? Number((g3bVal - booksVal).toFixed(2)) : null;
                    const ok =
                      (diffPortal3b !== null && Math.abs(diffPortal3b) <= 10) ||
                      (!hasImp && diff3bBooks !== null && Math.abs(diff3bBooks) <= 10);
                    const isDiff =
                      (diffPortal3b !== null && Math.abs(diffPortal3b) > 10) ||
                      (diff3bBooks !== null && Math.abs(diff3bBooks) > 10);

                    return (
                      <tr key={r.period} className={`hover:bg-indigo-50/40 ${ok ? "bg-emerald-50/40" : ""}`}>
                        <td className="px-2.5 py-1.5 font-mono font-bold whitespace-nowrap">
                          {fmtPeriod(r.period)} <span className="text-[9.5px] text-slate-500">({r.period})</span>
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono">{booksVal !== null && r.hasBooks ? `₹${fmtInr(booksVal)}` : "—"}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-sky-800">{r.has3b ? `₹${fmtInr(g3bVal)}` : "—"}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono font-bold text-indigo-900">{hasImp ? `₹${fmtInr(impVal)}` : "—"}</td>
                        <td className={`px-2.5 py-1.5 text-right font-mono font-bold ${diffPortal3b === null ? "text-slate-400" : Math.abs(diffPortal3b) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                          {diffPortal3b !== null ? `₹${fmtInr(diffPortal3b)}` : "—"}
                        </td>
                        <td className={`px-2.5 py-1.5 text-right font-mono font-bold ${diff3bBooks === null ? "text-slate-400" : Math.abs(diff3bBooks) <= 10 ? "text-emerald-700" : "text-amber-800"}`}>
                          {diff3bBooks !== null ? `₹${fmtInr(diff3bBooks)}` : "—"}
                        </td>
                        <td className="px-2.5 py-1.5">
                          {hasImp && diffPortal3b !== null && Math.abs(diffPortal3b) <= 10 ? (
                            <StatusPill kind="OK" text="Reconciled" />
                          ) : isDiff ? (
                            <StatusPill kind="DIFF" text={hasImp ? "Portal ≠ 3B" : "3B ≠ Books"} />
                          ) : ok ? (
                            <StatusPill kind="OK" text="3B = Books" />
                          ) : (
                            <StatusPill kind="PENDING" text={hasImp ? "Imported" : "Pending Import"} />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {matrixRows.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-3 py-4 text-center text-slate-500">
                        No rows in this period — upload your {activeSpec.form} export CSV/JSON above.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ENTRIES LOG: LINE-BY-LINE IMPORTED TRANSACTIONS */}
        {tab === "ENTRIES" && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                onClick={() => setEntryFilter("ALL")}
                className={`rounded px-2 py-0.5 text-[10px] font-bold border ${entryFilter === "ALL" ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white text-slate-700 border-slate-300"}`}
              >
                All ({entries.length})
              </button>
              {LEDGER_SPECS.map((s) => {
                const cnt = entries.filter((e) => e.ledgerType === s.type).length;
                return (
                  <button
                    key={s.type}
                    type="button"
                    onClick={() => setEntryFilter(s.type)}
                    className={`rounded px-2 py-0.5 text-[10px] font-bold border ${entryFilter === s.type ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white text-slate-700 border-slate-300"}`}
                  >
                    {s.short} ({cnt})
                  </button>
                );
              })}
            </div>
            <div className="overflow-x-auto max-h-72 rounded-lg border border-slate-200">
              <table className="w-full text-[10.5px] text-left">
                <thead className="bg-slate-50 text-[9.5px] uppercase text-slate-600 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-2 py-1">Ledger</th>
                    <th className="px-2 py-1">Period / Date</th>
                    <th className="px-2 py-1">Ref No.</th>
                    <th className="px-2 py-1">Description</th>
                    <th className="px-2 py-1">Dr/Cr</th>
                    <th className="px-2 py-1 text-right">IGST</th>
                    <th className="px-2 py-1 text-right">CGST</th>
                    <th className="px-2 py-1 text-right">SGST</th>
                    <th className="px-2 py-1 text-right">Total ₹</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredEntries.slice(0, 200).map((e) => (
                    <tr key={e.id} className="hover:bg-slate-50">
                      <td className="px-2 py-1 font-mono font-bold text-[#4c3cce]">{e.ledgerType}</td>
                      <td className="px-2 py-1 font-mono whitespace-nowrap">{e.period} {e.date ? `• ${e.date}` : ""}</td>
                      <td className="px-2 py-1 font-mono">{e.refNo || "—"}</td>
                      <td className="px-2 py-1 max-w-[240px] truncate">{e.description}</td>
                      <td className={`px-2 py-1 font-mono font-bold ${e.drCr === "DR" ? "text-rose-700" : e.drCr === "CR" ? "text-emerald-700" : "text-sky-700"}`}>{e.drCr}</td>
                      <td className="px-2 py-1 text-right font-mono">₹{fmtInr(e.igst)}</td>
                      <td className="px-2 py-1 text-right font-mono">₹{fmtInr(e.cgst)}</td>
                      <td className="px-2 py-1 text-right font-mono">₹{fmtInr(e.sgst)}</td>
                      <td className="px-2 py-1 text-right font-mono font-bold">₹{fmtInr(e.total)}</td>
                    </tr>
                  ))}
                  {filteredEntries.length === 0 && (
                    <tr>
                      <td colSpan={9} className="px-3 py-5 text-center text-slate-500">
                        No electronic ledger files imported yet — click any button in the bar above to upload your GSTN Portal CSV or JSON export.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
