"use client";

import { useMemo, useRef, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import { CheckCircle2, Download, Layers, Upload } from "lucide-react";
import {
  EXTRA_GST_RETURN_SCHEMAS,
  buildExtraReturnRecon,
  type ExtraGstReturnKey,
  type ExtraReturnTableRow,
  type ExtraReturnVoucherLite,
} from "@/lib/gst-extra-returns-recon";
import { csvSafeCell } from "@/lib/csv-safe";

interface GstExtraReturnsReconPanelProps {
  tenantId: string;
  entityId: string;
  retPeriod: string;
  taxpayerProfile: string;
  vouchers: ExtraReturnVoucherLite[];
  initialReturn?: ExtraGstReturnKey;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

function fmtInr(n: number) {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function statusPill(status: ExtraReturnTableRow["status"]) {
  switch (status) {
    case "RECONCILED":
      return (
        <span className="inline-flex items-center gap-0.5 rounded-full border border-emerald-300 bg-emerald-100 px-2 py-0.5 text-[9.5px] font-bold text-emerald-900">
          <CheckCircle2 className="h-2.5 w-2.5" /> Reconciled
        </span>
      );
    case "MISMATCH":
      return <span className="rounded-full border border-rose-300 bg-rose-100 px-2 py-0.5 text-[9.5px] font-bold text-rose-900">Mismatch</span>;
    case "BOOKS_ONLY":
      return <span className="rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[9.5px] font-bold text-amber-950">Books Only</span>;
    case "PORTAL_ONLY":
      return <span className="rounded-full border border-sky-300 bg-sky-100 px-2 py-0.5 text-[9.5px] font-bold text-sky-900">Portal Only</span>;
    case "PORTAL_PENDING":
      return <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[9.5px] font-bold text-indigo-800">Portal Pending</span>;
    default:
      return <span className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[9.5px] font-semibold text-slate-500">Nil</span>;
  }
}

export function GstExtraReturnsReconPanel({
  tenantId,
  entityId,
  retPeriod,
  taxpayerProfile,
  vouchers,
  initialReturn = "GSTR6",
  onStatus,
  onError,
}: GstExtraReturnsReconPanelProps) {
  const [activeKey, setActiveKey] = useState<ExtraGstReturnKey>(initialReturn);
  const [portalJsonByKey, setPortalJsonByKey] = useState<Partial<Record<ExtraGstReturnKey, string>>>({});
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const recon = useMemo(
    () => buildExtraReturnRecon(activeKey, vouchers, portalJsonByKey[activeKey]),
    [activeKey, vouchers, portalJsonByKey]
  );

  const isApplicable =
    recon.spec.applicableProfiles.includes(taxpayerProfile) ||
    taxpayerProfile === "ALL";

  const totals = useMemo(() => {
    return recon.rows.reduce(
      (acc, r) => {
        acc.bCnt += r.booksCount;
        acc.pCnt += r.portalCount;
        acc.bTx += r.booksTaxable;
        acc.pTx += r.portalTaxable;
        acc.bI += r.booksIgst;
        acc.pI += r.portalIgst;
        acc.bC += r.booksCgst;
        acc.pC += r.portalCgst;
        acc.bS += r.booksSgst;
        acc.pS += r.portalSgst;
        acc.bTax += r.booksTax;
        acc.pTax += r.portalTax;
        return acc;
      },
      { bCnt: 0, pCnt: 0, bTx: 0, pTx: 0, bI: 0, pI: 0, bC: 0, pC: 0, bS: 0, pS: 0, bTax: 0, pTax: 0 }
    );
  }, [recon.rows]);

  async function handleJsonUpload(file: File) {
    setImporting(true);
    onError(null);
    try {
      const text = await file.text();
      // Validate JSON locally first
      JSON.parse(text);
      setPortalJsonByKey((prev) => ({ ...prev, [activeKey]: text }));

      // Also archive SHA-256 verified snapshot in VPS PostgreSQL for audit trail
      const safePeriod = /^(0[1-9]|1[0-2])\d{4}$/.test(retPeriod) ? retPeriod : "122026";
      const res = await fetch("/api/gst/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "import_portal_json",
          tenantId,
          entityId,
          returnType: activeKey,
          retPeriod: safePeriod,
          portalJson: text,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.snapshotSaved) {
        onStatus(`Loaded & archived ${recon.spec.code} official JSON snapshot for ${safePeriod} ✓`);
      } else {
        onStatus(`Loaded ${recon.spec.code} JSON locally for live comparison (snapshot archive skipped).`);
      }
    } catch (err) {
      onError(err instanceof Error ? `Invalid ${recon.spec.code} JSON: ${err.message}` : "Failed to parse JSON");
    } finally {
      setImporting(false);
    }
  }

  function exportCsv() {
    const headers = [
      "Return",
      "Table",
      "Title",
      "Books Count",
      "Portal Count",
      "Books Taxable",
      "Portal Taxable",
      "Books IGST",
      "Books CGST",
      "Books SGST",
      "Books Total Tax",
      "Portal Total Tax",
      "Tax Diff",
      "Status",
      "Note",
    ];
    const lines = [
      headers.map(csvSafeCell).join(","),
      ...recon.rows.map((r) =>
        [
          recon.spec.code,
          r.code,
          r.title,
          r.booksCount,
          r.portalCount,
          r.booksTaxable,
          r.portalTaxable,
          r.booksIgst,
          r.booksCgst,
          r.booksSgst,
          r.booksTax,
          r.portalTax,
          r.diffTax,
          r.status,
          r.note,
        ]
          .map(csvSafeCell)
          .join(",")
      ),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${recon.spec.code}_Table_Wise_Reconciliation_${retPeriod}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="bg-white border border-slate-300 rounded-xl shadow-sm overflow-hidden text-xs">
      {/* Dark Executive Header matching GstReconCockpit */}
      <div className="bg-[#1c1f2e] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-bold text-sm flex flex-wrap items-center gap-2">
            <span>{recon.spec.code} — {recon.spec.title}</span>
            <span className="rounded-full bg-white/10 border border-white/20 px-2 py-0 text-[10px] font-semibold text-indigo-200">
              {recon.spec.section} • {recon.spec.frequency}
            </span>
          </div>
          <div className="text-[10.5px] text-indigo-200">
            Due: {formatDateDdMmYy(recon.spec.dueDate)} • Sequential GSTN table-by-table Books (black) vs Portal (blue) reconciliation
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={fileRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void handleJsonUpload(f);
            }}
          />
          <button
            type="button"
            disabled={importing}
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1 rounded bg-amber-400 hover:bg-amber-300 px-2.5 py-1 text-[10.5px] font-bold text-slate-950 disabled:opacity-50"
          >
            <Upload className="h-3 w-3" />
            {importing ? "Importing..." : `Import ${recon.spec.code} JSON`}
          </button>
          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-1 rounded border border-white/25 bg-white/10 hover:bg-white/20 px-2 py-1 text-[10.5px] font-bold text-white"
          >
            <Download className="h-3 w-3" /> CSV
          </button>
        </div>
      </div>

      {/* All 10 Returns Selector Strip */}
      <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-1">
        {EXTRA_GST_RETURN_SCHEMAS.map((s) => {
          const active = s.key === activeKey;
          const applicable = s.applicableProfiles.includes(taxpayerProfile);
          return (
            <button
              key={s.key}
              type="button"
              onClick={() => setActiveKey(s.key)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[10.5px] font-bold transition ${
                active
                  ? "bg-[#4c3cce] text-white border-[#4c3cce] shadow-sm"
                  : applicable
                    ? "bg-white text-slate-800 border-emerald-300 hover:bg-emerald-50"
                    : "bg-white text-slate-600 border-slate-300 hover:bg-slate-100"
              }`}
              title={`${s.title} (${s.section})`}
            >
              <span>{s.code}</span>
              {applicable && !active && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />}
            </button>
          );
        })}
      </div>

      {/* Applicability & Portal JSON Guidance Banner */}
      <div className="px-3.5 py-2 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[10.5px] bg-indigo-50/40">
        <div className="text-slate-700">
          {!isApplicable ? (
            <>
              <strong className="text-amber-900">Profile Note:</strong> Active entity profile is{" "}
              <code className="font-mono bg-white px-1 rounded border">{taxpayerProfile}</code>.{" "}
              <strong>{recon.spec.code}</strong> applies primarily to{" "}
              <strong>{recon.spec.applicableProfiles.join(" / ")}</strong> — shown here for full statutory coverage &amp; audit.
            </>
          ) : (
            <>
              <strong className="text-emerald-800">Applicable ✓</strong> ({taxpayerProfile}) — official tables displayed in GSTN sequence.
            </>
          )}
        </div>
        <div className="text-slate-600 font-mono text-[10px]">
          Portal path: {recon.spec.portalJsonHint}
        </div>
      </div>

      {/* Official Sequential Table-by-Table Matrix (exact Black = Books / Blue = Portal design!) */}
      <div className="overflow-x-auto">
        <table className="w-full text-[11px] text-left">
          <thead className="bg-slate-100 text-[9.5px] uppercase text-slate-600 border-b border-slate-300">
            <tr>
              <th className="px-3 py-2">Particulars ({recon.spec.code} Official Table)</th>
              <th className="px-2 py-2 text-right">Count</th>
              <th className="px-2.5 py-2 text-right">Taxable ₹</th>
              <th className="px-2 py-2 text-right">IGST ₹</th>
              <th className="px-2 py-2 text-right">CGST ₹</th>
              <th className="px-2 py-2 text-right">SGST ₹</th>
              <th className="px-2.5 py-2 text-right">Total Tax ₹</th>
              <th className="px-2 py-2 text-right">Diff ₹</th>
              <th className="px-3 py-2">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {recon.rows.map((r) => {
              const hasData = r.booksCount > 0 || r.portalCount > 0;
              return (
                <tr key={r.code} className={hasData ? "hover:bg-amber-50/50" : "opacity-65 hover:opacity-100"} title={r.note}>
                  <td className="px-3 py-2">
                    <div className="font-bold text-slate-900 flex items-center gap-1.5">
                      <Layers className="h-3.5 w-3.5 text-[#4c3cce] shrink-0" />
                      <span>{r.title}</span>
                    </div>
                    <div className="text-[10px] text-sky-700 italic pl-5">{r.note}</div>
                  </td>
                  <td className="px-2 py-2 text-right font-mono whitespace-nowrap">
                    <div className="font-semibold text-slate-900">{r.booksCount}</div>
                    <div className="text-sky-700 italic text-[10px]">{recon.portalSynced ? r.portalCount : "—"}</div>
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono whitespace-nowrap">
                    <div className="text-slate-900">{r.booksTaxable !== 0 ? `₹${fmtInr(r.booksTaxable)}` : "—"}</div>
                    <div className="text-sky-700 italic text-[10px]">{recon.portalSynced && r.portalTaxable !== 0 ? `₹${fmtInr(r.portalTaxable)}` : "—"}</div>
                  </td>
                  <td className="px-2 py-2 text-right font-mono whitespace-nowrap">
                    <div className="text-slate-900">{r.booksIgst !== 0 ? `₹${fmtInr(r.booksIgst)}` : "—"}</div>
                    <div className="text-sky-700 italic text-[10px]">{recon.portalSynced && r.portalIgst !== 0 ? `₹${fmtInr(r.portalIgst)}` : "—"}</div>
                  </td>
                  <td className="px-2 py-2 text-right font-mono whitespace-nowrap">
                    <div className="text-slate-900">{r.booksCgst !== 0 ? `₹${fmtInr(r.booksCgst)}` : "—"}</div>
                    <div className="text-sky-700 italic text-[10px]">{recon.portalSynced && r.portalCgst !== 0 ? `₹${fmtInr(r.portalCgst)}` : "—"}</div>
                  </td>
                  <td className="px-2 py-2 text-right font-mono whitespace-nowrap">
                    <div className="text-slate-900">{r.booksSgst !== 0 ? `₹${fmtInr(r.booksSgst)}` : "—"}</div>
                    <div className="text-sky-700 italic text-[10px]">{recon.portalSynced && r.portalSgst !== 0 ? `₹${fmtInr(r.portalSgst)}` : "—"}</div>
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono font-bold whitespace-nowrap">
                    <div className="text-slate-900">₹{fmtInr(r.booksTax)}</div>
                    <div className="text-sky-700 italic text-[10px]">{recon.portalSynced ? `₹${fmtInr(r.portalTax)}` : "—"}</div>
                  </td>
                  <td className={`px-2 py-2 text-right font-mono font-bold whitespace-nowrap ${!recon.portalSynced ? "text-slate-400" : Math.abs(r.diffTax) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                    {recon.portalSynced ? `₹${fmtInr(r.diffTax)}` : "—"}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{statusPill(r.status)}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot className="bg-slate-100 border-t-2 border-slate-400 font-mono font-bold">
            <tr>
              <td className="px-3 py-2 font-sans">
                <div className="text-slate-900">Total (Books)</div>
                <div className="text-sky-700 italic text-[10px]">Total (Portal)</div>
              </td>
              <td className="px-2 py-2 text-right">
                <div className="text-slate-900">{totals.bCnt}</div>
                <div className="text-sky-700 italic text-[10px]">{recon.portalSynced ? totals.pCnt : "—"}</div>
              </td>
              <td className="px-2.5 py-2 text-right">
                <div className="text-slate-900">₹{fmtInr(totals.bTx)}</div>
                <div className="text-sky-700 italic text-[10px]">{recon.portalSynced ? `₹${fmtInr(totals.pTx)}` : "—"}</div>
              </td>
              <td className="px-2 py-2 text-right">
                <div className="text-slate-900">₹{fmtInr(totals.bI)}</div>
                <div className="text-sky-700 italic text-[10px]">{recon.portalSynced ? `₹${fmtInr(totals.pI)}` : "—"}</div>
              </td>
              <td className="px-2 py-2 text-right">
                <div className="text-slate-900">₹{fmtInr(totals.bC)}</div>
                <div className="text-sky-700 italic text-[10px]">{recon.portalSynced ? `₹${fmtInr(totals.pC)}` : "—"}</div>
              </td>
              <td className="px-2 py-2 text-right">
                <div className="text-slate-900">₹{fmtInr(totals.bS)}</div>
                <div className="text-sky-700 italic text-[10px]">{recon.portalSynced ? `₹${fmtInr(totals.pS)}` : "—"}</div>
              </td>
              <td className="px-2.5 py-2 text-right">
                <div className="text-slate-900">₹{fmtInr(totals.bTax)}</div>
                <div className="text-sky-700 italic text-[10px]">{recon.portalSynced ? `₹${fmtInr(totals.pTax)}` : "—"}</div>
              </td>
              <td className={`px-2 py-2 text-right ${!recon.portalSynced ? "text-slate-400" : Math.abs(totals.bTax - totals.pTax) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                {recon.portalSynced ? `₹${fmtInr(totals.bTax - totals.pTax)}` : "—"}
              </td>
              <td className="px-3 py-2 font-sans text-[10px] text-slate-600">
                {recon.portalSynced ? "JSON Loaded" : "Books Only"}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
