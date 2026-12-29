"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Download, ExternalLink, RefreshCw, ShieldCheck, Upload, X } from "lucide-react";
import { fmtInr } from "./DisplayReportsAccountingViews";
import type { DrilldownTarget } from "./UniversalReportDrilldownModal";
import { cancelOrDeleteVoucher, type VoucherRowAction } from "@/lib/voucher-actions";

function downloadJson(name: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function StatutoryReportsRenderer({
  subReport,
  data,
  tenantId,
  onDrillDown,
  onOpenVoucher,
  onRefresh,
  onStatus,
}: {
  subReport: string;
  data: Record<string, unknown>;
  tenantId: string;
  onDrillDown?: (opts: Omit<DrilldownTarget, "sourceReport">) => void;
  onOpenVoucher: (voucherId: string, mode?: "view" | "alter") => void;
  onRefresh: () => void;
  onStatus: (msg: string) => void;
}) {
  const [statBusyId, setStatBusyId] = useState<string | null>(null);
  async function handleStatVoucherAction(action: VoucherRowAction, voucherId: string, voucherNo?: string) {
    if (!tenantId || !voucherId || statBusyId) return;
    setStatBusyId(voucherId);
    try {
      const res = await cancelOrDeleteVoucher({ tenantId, voucherId, voucherNumber: voucherNo, action });
      if (res.ok) {
        onStatus(res.message);
        onRefresh();
      } else if (!res.aborted) {
        onStatus(`Error: ${res.error}`);
      }
    } finally {
      setStatBusyId(null);
    }
  }
  const [g1Tab, setG1Tab] = useState<"tables" | "hsn" | "vouchers" | "uncertain">("tables");
  const [g1SectionFilter, setG1SectionFilter] = useState<string>("ALL");
  const [utilTab, setUtilTab] = useState<"rates" | "uqc" | "validate">("validate");
  const [utilSearch, setUtilSearch] = useState("");
  const [utilPage, setUtilPage] = useState(0);
  const [exceptionsOnly, setExceptionsOnly] = useState(false);
  const [arnInput, setArnInput] = useState("");
  const [msmeDraft, setMsmeDraft] = useState<Record<string, { enterpriseType: string; udyamRegNo: string; activityType: string; defaultCreditPeriod: number; maintainBillByBill: boolean }>>({});
  const [msmeFilter, setMsmeFilter] = useState<"ALL" | "DISALLOWED_43BH" | "MICRO_SMALL" | "EXEMPT_TRADER" | "NEEDS_UDYAM_CHECK">("ALL");
  const [challanDraft, setChallanDraft] = useState<Record<string, { cpin: string; cin: string; brnUtr: string; bankersDate: string }>>({});

  async function saveMsmeRow(row: Record<string, unknown>) {
    const id = String(row.partyId);
    const d = msmeDraft[id] ?? {
      enterpriseType: String(row.enterpriseType || "Unknown"),
      udyamRegNo: String(row.udyamRegNo || ""),
      activityType: String(row.activityType || ""),
      defaultCreditPeriod: Number(row.defaultCreditPeriod || 30),
      maintainBillByBill: Boolean(row.maintainBillByBill ?? true),
    };
    try {
      const res = await fetch("/api/accounting/display-reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update_msme", tenantId, updates: [{ partyId: id, ...d }] }),
      });
      if (res.ok) {
        onStatus("Party MSME registration saved.");
        onRefresh();
      } else {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        onStatus(`Could not save MSME registration: ${errJson.error || res.statusText}`);
      }
    } catch (e) {
      onStatus(`Could not save MSME registration: ${e instanceof Error ? e.message : "Network error"}`);
    }
  }

  async function verifyMsmeRow(row: Record<string, unknown>) {
    const id = String(row.partyId);
    const d = msmeDraft[id] ?? {
      enterpriseType: String(row.enterpriseType || "Unknown"),
      udyamRegNo: String(row.udyamRegNo || ""),
      activityType: String(row.activityType || ""),
      defaultCreditPeriod: Number(row.defaultCreditPeriod || 30),
      maintainBillByBill: Boolean(row.maintainBillByBill ?? true),
    };
    const regNo = d.udyamRegNo.trim().toUpperCase().replace(/\s+/g, "");
    if (!/^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/.test(regNo)) {
      onStatus("Invalid Udyam format. Expected UDYAM-XX-00-0000000.");
      return;
    }
    const rowEntityId = String(row.entityId || "");
    if (!rowEntityId) {
      onStatus(`Format valid (${regNo}). Verify live inside Party Master (+ Party / Edit Party) with active company selected.`);
      return;
    }
    try {
      const res = await fetch("/api/gst/gsp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "udyam_verify", entityId: rowEntityId, regNo }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        enterpriseType?: string;
        activityType?: string;
        enterpriseName?: string;
        error?: string;
      };
      if (res.ok && json.ok) {
        setMsmeDraft({
          ...msmeDraft,
          [id]: {
            ...d,
            udyamRegNo: regNo,
            enterpriseType: json.enterpriseType || d.enterpriseType,
            activityType: json.activityType || d.activityType,
          },
        });
        onStatus(`Verified ${regNo}: ${json.enterpriseName || String(row.name)} (${json.enterpriseType || d.enterpriseType}) — click Save to persist.`);
      } else {
        onStatus(String(json.error || `Udyam check failed for ${regNo}`));
      }
    } catch {
      onStatus("Network error verifying Udyam Registration.");
    }
  }

  async function saveChallanRow(row: Record<string, unknown>) {
    const id = String(row.bankAllocId);
    const d = challanDraft[id] ?? {
      cpin: String(row.cpin || ""),
      cin: String(row.cin || ""),
      brnUtr: String(row.brnUtr || ""),
      bankersDate: String(row.paymentDate || ""),
    };
    try {
      const res = await fetch("/api/accounting/display-reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update_challan", tenantId, bankAllocId: id, ...d }),
      });
      if (res.ok) {
        onStatus("GST Challan CPIN/CIN updated.");
        onRefresh();
      } else {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        onStatus(`Could not save challan: ${errJson.error || res.statusText}`);
      }
    } catch (e) {
      onStatus(`Could not save challan: ${e instanceof Error ? e.message : "Network error"}`);
    }
  }

  async function updateUqc(unitId: string, uqcCode: string) {
    try {
      const res = await fetch("/api/accounting/display-reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update_uqc", tenantId, unitId, uqcCode }),
      });
      if (res.ok) {
        onStatus("UQC mapping updated.");
        onRefresh();
      } else {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        onStatus(`Could not update UQC: ${errJson.error || res.statusText}`);
      }
    } catch (e) {
      onStatus(`Could not update UQC: ${e instanceof Error ? e.message : "Network error"}`);
    }
  }

  if (subReport === "msme_annexure" || subReport === "msme_update") {
    const annRows = (data.annexureRows as Array<Record<string, unknown>>) ?? [];
    const parties = (data.partyMsmeDetails as Array<Record<string, unknown>>) ?? [];
    const summary = (data.summary as Record<string, number> | undefined) ?? {
      totalVendors: annRows.length,
      microSmallCount: annRows.filter((r) => ["Micro", "Small"].includes(String(r.enterpriseType))).length,
      mediumCount: annRows.filter((r) => String(r.enterpriseType) === "Medium").length,
      nonMsmeCount: annRows.filter((r) => String(r.enterpriseType) === "Non-MSME").length,
      tradersExemptCount: annRows.filter((r) => String(r.complianceStatus) === "EXEMPT_TRADER").length,
      unverifiedUnknownCount: annRows.filter((r) => String(r.complianceStatus) === "NEEDS_UDYAM_CHECK").length,
      totalOutstandingOver45Amt: annRows.reduce((s, r) => s + Number(r.outAfterAmt || 0), 0),
      sec43bhDisallowedAmt: annRows.reduce((s, r) => s + Number(r.sec43bhDisallowedAmt || 0), 0),
      paidAfter45Amt: annRows.reduce((s, r) => s + Number(r.paidAfterAmt || 0), 0),
    };
    if (subReport === "msme_annexure") {
      const visibleRows = annRows.filter((r) => {
        if (msmeFilter === "ALL") return true;
        if (msmeFilter === "MICRO_SMALL") return ["Micro", "Small"].includes(String(r.enterpriseType));
        return String(r.complianceStatus || "") === msmeFilter;
      });
      const exportMsmeCsv = () => {
        const hdr = ["Party Name", "PAN", "Udyam No", "Enterprise Type", "Activity", "43B(h) Status", "Paid <=45d", "Paid >45d", "Outst <=45d", "Outst >45d", "Sec 43B(h) Disallowed"];
        const lines = [hdr.join(",")];
        for (const r of visibleRows) {
          lines.push(
            [
              `"${String(r.partyName || "").replace(/"/g, '""')}"`,
              String(r.pan || ""),
              String(r.udyamRegNo || ""),
              String(r.enterpriseType || ""),
              String(r.activityType || ""),
              String(r.complianceStatus || ""),
              Number(r.paidWithinAmt || 0).toFixed(2),
              Number(r.paidAfterAmt || 0).toFixed(2),
              Number(r.outWithinAmt || 0).toFixed(2),
              Number(r.outAfterAmt || 0).toFixed(2),
              Number(r.sec43bhDisallowedAmt || 0).toFixed(2),
            ].join(",")
          );
        }
        const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `MSME_Compliance_Sec43Bh_${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      };
      return (
        <div className="space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/50 px-3 py-2">
            <div>
              <div className="font-bold text-slate-900">
                MSME Compliance Report — Section 43B(h) &amp; Form MSME-1 (45-Day Limit)
              </div>
              <div className="text-[10.5px] text-slate-600">
                Traders exempt from Sec 43B(h) disallowance; Micro/Small Manufacturing &amp; Services overdue &gt;45 days flagged for IT disallowance &amp; Sec 16 interest risk.
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <a
                href="https://udyamregistration.gov.in/Udyam_Verify.aspx"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[10.5px] font-bold text-emerald-800 hover:bg-emerald-100"
              >
                <ExternalLink className="h-3 w-3" /> Free Udyam Portal
              </a>
              <button
                type="button"
                onClick={exportMsmeCsv}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[10.5px] font-semibold hover:bg-slate-50"
              >
                <Download className="h-3 w-3" /> Export CSV
              </button>
              <button
                type="button"
                onClick={() => downloadJson(`MSME_Form1_Sec43Bh_${new Date().toISOString().slice(0, 10)}.json`, { summary, rows: visibleRows })}
                className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-2.5 py-1 text-[10.5px] font-semibold text-white hover:opacity-90"
              >
                <Download className="h-3 w-3" /> MSME-1 JSON
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            <div className="rounded-lg border border-slate-200 bg-white p-2.5">
              <div className="text-[10px] font-bold uppercase text-slate-500">Total Vendors</div>
              <div className="font-mono text-base font-extrabold text-slate-900">{summary.totalVendors}</div>
            </div>
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-2.5">
              <div className="text-[10px] font-bold uppercase text-[#4c3cce]">Micro / Small</div>
              <div className="font-mono text-base font-extrabold text-indigo-950">{summary.microSmallCount}</div>
            </div>
            <div className="rounded-lg border border-rose-200 bg-rose-50/50 p-2.5">
              <div className="text-[10px] font-bold uppercase text-rose-700">43B(h) Disallowed</div>
              <div className="font-mono text-base font-extrabold text-rose-900">₹{fmtInr(summary.sec43bhDisallowedAmt)}</div>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-2.5">
              <div className="text-[10px] font-bold uppercase text-amber-800">Paid &gt;45d (Interest)</div>
              <div className="font-mono text-base font-extrabold text-amber-900">₹{fmtInr(summary.paidAfter45Amt)}</div>
            </div>
            <div className="rounded-lg border border-slate-300 bg-slate-50 p-2.5">
              <div className="text-[10px] font-bold uppercase text-slate-600">Needs Udyam Check</div>
              <div className="font-mono text-base font-extrabold text-slate-800">{summary.unverifiedUnknownCount}</div>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["ALL", `All (${annRows.length})`],
                ["DISALLOWED_43BH", `43B(h) Disallowed (${annRows.filter((r) => r.complianceStatus === "DISALLOWED_43BH").length})`],
                ["MICRO_SMALL", `Micro/Small (${summary.microSmallCount})`],
                ["EXEMPT_TRADER", `Traders Exempt (${summary.tradersExemptCount})`],
                ["NEEDS_UDYAM_CHECK", `Needs Udyam Check (${summary.unverifiedUnknownCount})`],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setMsmeFilter(k)}
                className={`rounded-full border px-2.5 py-1 text-[10.5px] font-bold transition ${
                  msmeFilter === k
                    ? "border-[#4c3cce] bg-[#4c3cce] text-white"
                    : "border-slate-300 bg-white text-slate-700 hover:border-[#4c3cce]"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-[11px] font-mono">
              <thead className="bg-slate-100 border-b text-slate-700">
                <tr>
                  <th className="py-2 px-3 text-left font-sans">Particulars</th>
                  <th className="py-2 px-2 text-left">PAN / Udyam</th>
                  <th className="py-2 px-2 text-left font-sans">Status</th>
                  <th className="py-2 px-2 text-right">Paid ≤45d</th>
                  <th className="py-2 px-2 text-right">Paid &gt;45d</th>
                  <th className="py-2 px-2 text-right">Outst. ≤45d</th>
                  <th className="py-2 px-3 text-right text-rose-700">Outst. &gt;45d</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleRows.map((r, i) => {
                  const st = String(r.complianceStatus || "NEEDS_UDYAM_CHECK");
                  const badgeCls =
                    st === "DISALLOWED_43BH"
                      ? "bg-rose-100 text-rose-800 border-rose-300"
                      : st === "AT_RISK"
                        ? "bg-amber-100 text-amber-900 border-amber-300"
                        : st === "EXEMPT_TRADER" || st === "EXEMPT_MEDIUM_NON_MSME"
                          ? "bg-sky-50 text-sky-800 border-sky-200"
                          : st === "COMPLIANT"
                            ? "bg-emerald-100 text-emerald-800 border-emerald-300"
                            : "bg-slate-100 text-slate-700 border-slate-300";
                  const badgeLbl =
                    st === "DISALLOWED_43BH"
                      ? "43B(h) Disallowed"
                      : st === "AT_RISK"
                        ? "At Risk"
                        : st === "EXEMPT_TRADER"
                          ? "Exempt (Trader)"
                          : st === "EXEMPT_MEDIUM_NON_MSME"
                            ? "Exempt"
                            : st === "COMPLIANT"
                              ? "Compliant"
                              : "Verify Udyam";
                  return (
                    <tr
                      key={i}
                      onClick={() =>
                        onDrillDown?.({
                          title: `MSME Supplier: ${String(r.partyName)}`,
                          mode: "ACCOUNT",
                          accountName: String(r.partyName),
                        })
                      }
                      className="hover:bg-indigo-50/70 cursor-pointer"
                    >
                      <td className="py-1.5 px-3 font-sans font-semibold underline decoration-indigo-300 underline-offset-2">
                        {String(r.partyName)}{" "}
                        <span className="text-[10px] font-normal text-slate-500">
                          ({String(r.enterpriseType)}{r.activityType ? ` · ${String(r.activityType)}` : ""})
                        </span>
                      </td>
                      <td className="py-1.5 px-2 text-[#4c3cce]">
                        <div>{String(r.pan || "—")}</div>
                        {Boolean(r.udyamRegNo) && <div className="text-[9.5px] text-slate-500">{String(r.udyamRegNo)}</div>}
                      </td>
                      <td className="py-1.5 px-2 font-sans">
                        <span className={`inline-block rounded-full border px-2 py-0.5 text-[9.5px] font-bold whitespace-nowrap ${badgeCls}`}>
                          {badgeLbl}
                        </span>
                      </td>
                      <td className="py-1.5 px-2 text-right">{String(r.paidWithinCount)} / ₹{fmtInr(Number(r.paidWithinAmt))}</td>
                      <td className="py-1.5 px-2 text-right text-amber-700">{String(r.paidAfterCount)} / ₹{fmtInr(Number(r.paidAfterAmt))}</td>
                      <td className="py-1.5 px-2 text-right">{String(r.outWithinCount)} / ₹{fmtInr(Number(r.outWithinAmt))}</td>
                      <td className="py-1.5 px-3 text-right font-bold text-rose-700">{String(r.outAfterCount)} / ₹{fmtInr(Number(r.outAfterAmt))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      );
    }
    return (
      <div className="space-y-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/40 px-3 py-2 text-[11px] text-slate-700">
          <span>
            <strong>Verify MSME:</strong> Use <strong>Verify</strong> (live API via configured <code className="font-mono">GSTIN_API_KEY</code>) or click <strong>Portal ↗</strong> to copy Udyam No. &amp; check free on <code className="font-mono">udyamregistration.gov.in</code>.
          </span>
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-[11px]">
            <thead className="bg-slate-100 border-b text-slate-700">
              <tr>
                <th className="py-2 px-2 text-left">Party</th>
                <th className="py-2 px-2 text-left">Enterprise Type</th>
                <th className="py-2 px-2 text-left">UDYAM Reg No.</th>
                <th className="py-2 px-2 text-left">Activity</th>
                <th className="py-2 px-2 text-right">Credit Days</th>
                <th className="py-2 px-2 text-right">Actions</th>
              </tr>
            </thead>
          <tbody className="divide-y divide-slate-100">
            {parties.slice(0, 120).map((p) => {
              const id = String(p.partyId);
              const d = msmeDraft[id] ?? {
                enterpriseType: String(p.enterpriseType || "Unknown"),
                udyamRegNo: String(p.udyamRegNo || ""),
                activityType: String(p.activityType || ""),
                defaultCreditPeriod: Number(p.defaultCreditPeriod || 30),
                maintainBillByBill: Boolean(p.maintainBillByBill ?? true),
              };
              return (
                <tr key={id}>
                  <td className="py-1.5 px-2 font-semibold">{String(p.name)}</td>
                  <td className="py-1.5 px-2">
                    <select value={d.enterpriseType} onChange={(e) => setMsmeDraft({ ...msmeDraft, [id]: { ...d, enterpriseType: e.target.value } })} className="rounded border px-1.5 py-1">
                      <option value="Unknown">Unknown</option>
                      <option value="Micro">Micro</option>
                      <option value="Small">Small</option>
                      <option value="Medium">Medium</option>
                      <option value="Non-MSME">Non-MSME</option>
                    </select>
                  </td>
                  <td className="py-1.5 px-2">
                    <input value={d.udyamRegNo} onChange={(e) => setMsmeDraft({ ...msmeDraft, [id]: { ...d, udyamRegNo: e.target.value } })} placeholder="UDYAM-DL-00-0000000" className="rounded border px-2 py-1 font-mono w-40" />
                  </td>
                  <td className="py-1.5 px-2">
                    <select value={d.activityType} onChange={(e) => setMsmeDraft({ ...msmeDraft, [id]: { ...d, activityType: e.target.value } })} className="rounded border px-1.5 py-1">
                      <option value="">—</option>
                      <option value="Manufacturing">Manufacturing</option>
                      <option value="Services">Services</option>
                      <option value="Traders">Traders</option>
                    </select>
                  </td>
                  <td className="py-1.5 px-2 text-right">
                    <input type="number" value={d.defaultCreditPeriod} onChange={(e) => setMsmeDraft({ ...msmeDraft, [id]: { ...d, defaultCreditPeriod: Number(e.target.value) } })} className="rounded border px-1.5 py-1 w-16 text-right font-mono" />
                  </td>
                  <td className="py-1.5 px-2 text-right whitespace-nowrap space-x-1">
                    <button
                      type="button"
                      onClick={() => {
                        const reg = d.udyamRegNo.trim().toUpperCase();
                        if (reg && typeof navigator !== "undefined" && navigator.clipboard) {
                          void navigator.clipboard.writeText(reg).catch(() => {});
                          onStatus(`Copied ${reg} — check free on udyamregistration.gov.in`);
                        }
                        window.open("https://udyamregistration.gov.in/Udyam_Verify.aspx", "_blank", "noopener,noreferrer");
                      }}
                      className="rounded border border-slate-300 bg-white text-slate-700 px-2 py-1 font-semibold hover:bg-slate-50"
                      title="Copy Udyam No. & open official free verification portal"
                    >
                      Portal ↗
                    </button>
                    <button type="button" onClick={() => void verifyMsmeRow(p)} className="rounded border border-emerald-300 bg-emerald-50 text-emerald-800 px-2 py-1 font-semibold hover:bg-emerald-100">Verify</button>
                    <button type="button" onClick={() => void saveMsmeRow(p)} className="rounded bg-[#4c3cce] text-white px-2.5 py-1 font-semibold">Save</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
          </table>
        </div>
      </div>
    );
  }

  // GST Suite Sub-reports
  const g1 = (data.gstr1 as Record<string, unknown>) ?? {};
  const g3 = (data.gstr3b as Record<string, unknown>) ?? {};
  const ann = (data.annualComputation as Record<string, unknown>) ?? {};
  const ewb = (data.ewayBill as Record<string, unknown>) ?? {};
  const challans = (data.challans as Array<Record<string, unknown>>) ?? [];
  const util = (data.utilities as Record<string, unknown>) ?? {};
  const rcm = (data.reverseCharge as Record<string, number>) ?? {};
  const ims = (data.ims as Record<string, unknown>) ?? {};
  const recon = (data.reconciliation as Record<string, Record<string, unknown>>) ?? {};

  if (subReport === "gstr1") {
    const tables = (g1.tables as Array<Record<string, unknown>>) ?? [];
    const hsnB2b = (g1.hsnB2b as Array<Record<string, unknown>>) ?? [];
    const vchs = (g1.allVouchers as Array<Record<string, unknown>>) ?? (g1.partyDrilldown as Array<Record<string, unknown>>) ?? [];
    const nilVchs = (g1.nilVouchers as Array<Record<string, unknown>>) ?? [];
    const uncert = (g1.uncertainVouchers as Array<Record<string, unknown>>) ?? [];
    const activeG1List =
      g1Tab === "uncertain"
        ? uncert
        : g1SectionFilter === "NIL"
          ? nilVchs
          : g1SectionFilter === "ALL"
            ? vchs
            : vchs.filter((v) => String(v.sectionKey || "B2B") === g1SectionFilter);
    return (
      <div className="space-y-3 text-xs">
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {[
            { l: "Total Vouchers", v: g1.totalVouchers },
            { l: "Included in Return", v: g1.includedCount },
            { l: "Ready / Not Uploaded", v: g1.readyForUpload },
            { l: "Not Relevant", v: g1.notRelevant },
            { l: "Uncertain (Fix Needed)", v: g1.uncertainCount },
          ].map((c) => (
            <div key={c.l} className="rounded-lg border border-slate-200 bg-slate-50 p-2">
              <div className="text-[10px] text-slate-500">{c.l}</div>
              <div className={`font-mono text-sm font-bold ${c.l.includes("Uncertain") && Number(c.v) > 0 ? "text-amber-700" : ""}`}>{String(c.v || 0)}</div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-1.5">
            {[
              { id: "tables", label: "Return View (4A–13)" },
              { id: "hsn", label: "HSN/SAC Summary (Table 12)" },
              { id: "vouchers", label: "Voucher-wise (F5)" },
              { id: "uncertain", label: `Uncertain (${uncert.length})` },
            ].map((b) => (
              <button key={b.id} type="button" onClick={() => setG1Tab(b.id as typeof g1Tab)} className={`rounded-lg px-2.5 py-1.5 font-semibold border ${g1Tab === b.id ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white border-slate-300"}`}>
                {b.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <input value={arnInput} onChange={(e) => setArnInput(e.target.value)} placeholder="ARN (optional)" className="rounded border px-2 py-1 text-[11px] font-mono w-32" />
            <button
              type="button"
              onClick={async () => {
                const ids = vchs.map((v) => String(v.id));
                if (ids.length === 0) return;
                if (typeof window !== "undefined" && !window.confirm(`Mark ${ids.length} GSTR-1 voucher(s) as FILED${arnInput.trim() ? ` (ARN: ${arnInput.trim()})` : ""}?`)) return;
                try {
                  const res = await fetch("/api/accounting/display-reports", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ action: "mark_period_filed", tenantId, voucherIds: ids, arnNo: arnInput }),
                  });
                  const json = await res.json().catch(() => ({}));
                  if (!res.ok) {
                    onStatus(`Failed to mark filed: ${typeof json.error === "string" ? json.error : res.statusText}`);
                    return;
                  }
                  onStatus("GSTR-1 period marked as FILED.");
                  onRefresh();
                } catch (e) {
                  onStatus(`Failed to mark filed: ${e instanceof Error ? e.message : "Network error"}`);
                }
              }}
              className="rounded-lg bg-emerald-600 text-white px-2.5 py-1 font-semibold"
            >
              Mark Filed (F10)
            </button>
            <button type="button" onClick={() => downloadJson("GSTR1_OFFLINE.json", g1)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold">
              <Download className="h-3 w-3" /> JSON
            </button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200">
          {g1Tab === "tables" && (
            <table className="w-full text-[11px] font-mono">
              <thead className="bg-slate-100 border-b text-slate-700">
                <tr>
                  <th className="py-2 px-3 text-left font-sans">Return Table</th>
                  <th className="py-2 px-2 text-right">Vch</th>
                  <th className="py-2 px-2 text-right">Taxable</th>
                  <th className="py-2 px-2 text-right">IGST</th>
                  <th className="py-2 px-2 text-right">CGST</th>
                  <th className="py-2 px-2 text-right">SGST/UTGST</th>
                  <th className="py-2 px-2 text-right">Tax</th>
                  <th className="py-2 px-3 text-right">Invoice Amt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {tables.map((t) => {
                  const cnt = Number(t.count || 0);
                  const tKey = String(t.key);
                  return (
                    <tr
                      key={tKey}
                      onClick={() => {
                        if (cnt > 0) {
                          setG1SectionFilter(tKey);
                          setG1Tab("vouchers");
                        }
                      }}
                      className={cnt > 0 ? "hover:bg-indigo-50/60 cursor-pointer" : "opacity-60"}
                    >
                      <td className="py-1.5 px-3 font-sans font-semibold text-slate-900">
                        {String(t.label)}
                        {cnt > 0 && (
                          <span className="ml-2 rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[9px] font-bold text-[#4c3cce]">
                            Drill →
                          </span>
                        )}
                      </td>
                      <td className="py-1.5 px-2 text-right font-bold">{String(t.count)}</td>
                      <td className="py-1.5 px-2 text-right">{fmtInr(Number(t.taxable))}</td>
                      <td className="py-1.5 px-2 text-right">{fmtInr(Number(t.igst))}</td>
                      <td className="py-1.5 px-2 text-right">{fmtInr(Number(t.cgst))}</td>
                      <td className="py-1.5 px-2 text-right">{fmtInr(Number(t.sgst))}</td>
                      <td className="py-1.5 px-2 text-right font-bold">{fmtInr(Number(t.tax))}</td>
                      <td className="py-1.5 px-3 text-right font-bold">{fmtInr(Number(t.total))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {g1Tab === "hsn" && (
            <table className="w-full text-[11px] font-mono">
              <thead className="bg-slate-100 border-b text-slate-700">
                <tr>
                  <th className="py-2 px-3 text-left">HSN/SAC</th>
                  <th className="py-2 px-2 text-left">UQC</th>
                  <th className="py-2 px-2 text-right">Qty</th>
                  <th className="py-2 px-2 text-right">Rate %</th>
                  <th className="py-2 px-2 text-right">Taxable</th>
                  <th className="py-2 px-2 text-right">IGST</th>
                  <th className="py-2 px-2 text-right">CGST</th>
                  <th className="py-2 px-2 text-right">SGST</th>
                  <th className="py-2 px-3 text-right">Tax Amt</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {hsnB2b.map((h, i) => (
                  <tr key={i}>
                    <td className="py-1.5 px-3 font-bold">{String(h.hsn)}<div className="text-[10px] italic font-sans font-normal text-slate-500">{String(h.description)}</div></td>
                    <td className="py-1.5 px-2">{String(h.uqc)}</td>
                    <td className="py-1.5 px-2 text-right">{String(h.qty)}</td>
                    <td className="py-1.5 px-2 text-right">{String(h.taxRate)}%</td>
                    <td className="py-1.5 px-2 text-right">{fmtInr(Number(h.taxable))}</td>
                    <td className="py-1.5 px-2 text-right">{fmtInr(Number(h.igst))}</td>
                    <td className="py-1.5 px-2 text-right">{fmtInr(Number(h.cgst))}</td>
                    <td className="py-1.5 px-2 text-right">{fmtInr(Number(h.sgst))}</td>
                    <td className="py-1.5 px-3 text-right font-bold">{fmtInr(Number(h.tax))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {(g1Tab === "vouchers" || g1Tab === "uncertain") && (
            <div>
              {g1Tab === "vouchers" && (
                <div className="px-3 py-1.5 bg-indigo-50/60 border-b border-indigo-100 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="font-semibold text-indigo-950">
                    Showing {activeG1List.length} vouchers • Table:{" "}
                    <span className="font-mono font-bold">{g1SectionFilter}</span>
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {["ALL", "B2B", "B2CL", "EXPORTS", "B2CS", "CDNR", "CDNUR", "NIL"].map((sk) => (
                      <button
                        key={sk}
                        type="button"
                        onClick={() => setG1SectionFilter(sk)}
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold border ${
                          g1SectionFilter === sk
                            ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                            : "bg-white text-slate-700 border-slate-300"
                        }`}
                      >
                        {sk}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setG1Tab("tables")}
                      className="rounded px-2 py-0.5 text-[10px] font-bold border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                    >
                      ← Back to Tables
                    </button>
                  </div>
                </div>
              )}
              <table className="w-full text-[11px]">
                <thead className="bg-slate-100 border-b text-slate-700">
                  <tr>
                    <th className="py-2 px-2 text-left">Date / Vch No</th>
                    <th className="py-2 px-2 text-left">Table</th>
                    <th className="py-2 px-2 text-left">Party / GSTIN</th>
                    <th className="py-2 px-2 text-right">Taxable</th>
                    <th className="py-2 px-2 text-right">IGST</th>
                    <th className="py-2 px-2 text-right">C+S GST</th>
                    <th className="py-2 px-2 text-right">Status</th>
                    <th className="py-2 px-2 text-right">Open Entry</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {activeG1List.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-6 text-center font-sans text-slate-500">
                        No vouchers found in this GSTR-1 table for the selected period.
                      </td>
                    </tr>
                  ) : (
                    activeG1List.map((v) => (
                      <tr key={String(v.id)} className="hover:bg-indigo-50/40">
                        <td className="py-1.5 px-2">{String(v.postingDate)} • {String(v.voucherNumber)}</td>
                        <td className="py-1.5 px-2 text-[10px] font-bold text-[#4c3cce]">{String(v.sectionKey || "B2B")}</td>
                        <td className="py-1.5 px-2 font-sans">
                          {String(v.partyName)}{" "}
                          <span className="font-mono text-[10px] text-slate-500">{String(v.gstin || "")}</span>
                        </td>
                        <td className="py-1.5 px-2 text-right">{fmtInr(Number(v.taxableAmount))}</td>
                        <td className="py-1.5 px-2 text-right">{fmtInr(Number(v.igstAmount || 0))}</td>
                        <td className="py-1.5 px-2 text-right">{fmtInr(Number(v.cgstAmount || 0) + Number(v.sgstAmount || 0))}</td>
                        <td className="py-1.5 px-2 text-right text-[10px] font-bold">{String(v.gstFilingStatus || v.gstReconStatus)}</td>
                        <td className="py-1.5 px-2 text-right whitespace-nowrap font-sans">
                          <button
                            type="button"
                            onClick={() => onOpenVoucher(String(v.id), "view")}
                            className="rounded border border-sky-300 bg-sky-50 px-1.5 py-0.5 text-[10px] font-bold text-sky-900 hover:bg-sky-100 mr-1"
                          >
                            Read-Only
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenVoucher(String(v.id), "alter")}
                            className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-950 hover:bg-amber-100 mr-1"
                          >
                            Alter
                          </button>
                          <button
                            type="button"
                            disabled={statBusyId === String(v.id)}
                            onClick={() => void handleStatVoucherAction("cancel", String(v.id), String(v.voucherNumber || ""))}
                            className="rounded border border-orange-300 bg-orange-50 px-1.5 py-0.5 text-[10px] font-bold text-orange-900 hover:bg-orange-100 mr-1 disabled:opacity-40"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={statBusyId === String(v.id)}
                            onClick={() => void handleStatVoucherAction("delete", String(v.id), String(v.voucherNumber || ""))}
                            className="rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-800 hover:bg-rose-100 disabled:opacity-40"
                          >
                            Del
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (subReport === "gstr3b") {
    const sections = [
      { label: "3.1a Outward Taxable Supplies", row: g3.t31a as Record<string, number> },
      { label: "3.1b Outward Taxable (Zero Rated / Exports)", row: g3.t31b as Record<string, number> },
      { label: "3.1c Nil Rated / Exempt Outward", row: g3.t31c as Record<string, number> },
      { label: "3.1d Inward Reverse Charge (RCM)", row: g3.t31d as Record<string, number> },
      { label: "3.2 Interstate Supplies (Unregistered)", row: g3.t32Unreg as Record<string, number> },
      { label: "4A(1) ITC — Import of Goods", row: g3.t4a1ImportGoods as Record<string, number> },
      { label: "4A(3) ITC — Reverse Charge", row: g3.t4a3Rcm as Record<string, number> },
      { label: "4A(5) ITC — All Other Eligible ITC", row: g3.t4a5OtherItc as Record<string, number> },
      { label: "4B ITC Reversed / Ineligible", row: g3.t4bReversed as Record<string, number> },
      { label: "4C Net Input Tax Credit Available", row: g3.t4cNetItc as Record<string, number> },
    ];
    return (
      <div className="space-y-3 text-xs">
        <div className="flex justify-end">
          <button type="button" onClick={() => downloadJson("GSTR3B_OFFLINE.json", g3)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold">
            <Download className="h-3.5 w-3.5" /> Export GSTR-3B JSON
          </button>
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-[11px] font-mono">
            <thead className="bg-slate-100 border-b text-slate-700">
              <tr>
                <th className="py-2 px-3 text-left font-sans">Table / Description</th>
                <th className="py-2 px-2 text-right">Taxable</th>
                <th className="py-2 px-2 text-right">IGST</th>
                <th className="py-2 px-2 text-right">CGST</th>
                <th className="py-2 px-2 text-right">SGST/UTGST</th>
                <th className="py-2 px-3 text-right">Total Tax</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {sections.map((s) => {
                const isItc = s.label.startsWith("4");
                const isRcm = s.label.includes("RCM") || s.label.includes("Reverse Charge");
                return (
                  <tr
                    key={s.label}
                    onClick={() =>
                      onDrillDown?.({
                        title: `GSTR-3B: ${s.label}`,
                        mode: isItc ? "GROUP" : "VOUCHER_TYPE",
                        ...(isItc
                          ? { groupName: isRcm ? "Duties & Taxes" : "Duties & Taxes" }
                          : { voucherType: isRcm ? "PURCHASE" : "SALES" }),
                      })
                    }
                    className="hover:bg-indigo-50/70 cursor-pointer"
                  >
                    <td className="py-1.5 px-3 font-sans font-semibold underline decoration-indigo-300 underline-offset-2">{s.label}</td>
                    <td className="py-1.5 px-2 text-right">{fmtInr(s.row?.taxable)}</td>
                    <td className="py-1.5 px-2 text-right">{fmtInr(s.row?.igst)}</td>
                    <td className="py-1.5 px-2 text-right">{fmtInr(s.row?.cgst)}</td>
                    <td className="py-1.5 px-2 text-right">{fmtInr(s.row?.sgst)}</td>
                    <td className="py-1.5 px-3 text-right font-bold">{fmtInr(s.row?.tax)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (subReport === "annual_computation") {
    const outM = (ann.monthlyOutward as Array<Record<string, unknown>>) ?? [];
    const inM = (ann.monthlyInward as Array<Record<string, unknown>>) ?? [];
    const outTaxableTot = outM.reduce((s, m) => s + Number(m.taxable || 0), 0);
    const outTaxTot = outM.reduce((s, m) => s + Number(m.tax || 0), 0);
    const inTaxableTot = inM.reduce((s, m) => s + Number(m.taxable || 0), 0);
    const inTaxTot = inM.reduce((s, m) => s + Number(m.tax || 0), 0);
    const netDiff = outTaxTot - inTaxTot;
    return (
      <div className="space-y-3 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <button
            type="button"
            onClick={() => onDrillDown?.({ title: "GSTR-9 Outward Liability (Sales)", mode: "VOUCHER_TYPE", voucherType: "SALES" })}
            className="rounded-xl border border-slate-200 bg-slate-50 hover:border-[#4c3cce] hover:bg-indigo-50/40 p-3 text-left cursor-pointer"
          >
            <div className="text-[10px] font-bold uppercase text-slate-500">Outward Liability (Sales) ↗</div>
            <div className="font-mono text-base font-extrabold text-slate-900 mt-0.5">₹{fmtInr(outTaxTot)}</div>
            <div className="text-[10px] text-slate-500 font-mono">Taxable: ₹{fmtInr(outTaxableTot)}</div>
          </button>
          <button
            type="button"
            onClick={() => onDrillDown?.({ title: "GSTR-9 Inward ITC (Purchases)", mode: "VOUCHER_TYPE", voucherType: "PURCHASE" })}
            className="rounded-xl border border-emerald-200 bg-emerald-50 hover:border-emerald-400 hover:bg-emerald-100/70 p-3 text-left cursor-pointer"
          >
            <div className="text-[10px] font-bold uppercase text-emerald-700">Inward ITC (Purchases) ↗</div>
            <div className="font-mono text-base font-extrabold text-emerald-800 mt-0.5">₹{fmtInr(inTaxTot)}</div>
            <div className="text-[10px] text-emerald-700 font-mono">Taxable: ₹{fmtInr(inTaxableTot)}</div>
          </button>
          <button
            type="button"
            onClick={() => onDrillDown?.({ title: "GSTR-9 Net Tax (Liability vs ITC)", mode: "GROUP", groupName: "Duties & Taxes" })}
            className="rounded-xl border border-indigo-200 bg-indigo-50 hover:border-[#4c3cce] hover:bg-indigo-100/70 p-3 text-left cursor-pointer"
          >
            <div className="text-[10px] font-bold uppercase text-[#4c3cce]">Net Tax (Liability − ITC) ↗</div>
            <div className={`font-mono text-base font-extrabold mt-0.5 ${netDiff >= 0 ? "text-[#4c3cce]" : "text-emerald-700"}`}>
              {netDiff >= 0 ? `Payable ₹${fmtInr(netDiff)}` : `Credit ₹${fmtInr(Math.abs(netDiff))}`}
            </div>
            <div className="text-[10px] text-slate-600">Click to drill Duties &amp; Taxes → Months → Vouchers</div>
          </button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border border-slate-200 overflow-x-auto bg-white">
            <div className="px-3 py-2 bg-slate-100 font-bold border-b border-slate-200">Outward Liability (Monthly GSTR-9 Helper — Click Month)</div>
            <table className="w-full text-[11px] font-mono">
              <thead className="bg-slate-50 border-b text-slate-600">
                <tr>
                  <th className="py-1.5 px-2.5 text-left font-sans">Month</th>
                  <th className="py-1.5 px-2 text-right">Taxable ₹</th>
                  <th className="py-1.5 px-2.5 text-right">Output GST ₹</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {outM.map((m) => {
                  const ym = String(m.month || "");
                  const ymRange = /^\d{4}-\d{2}$/.test(ym)
                    ? {
                        fromDate: `${ym}-01`,
                        toDate: `${ym}-${String(new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}`,
                      }
                    : {};
                  return (
                  <tr
                    key={ym}
                    onClick={() => onDrillDown?.({ title: `GSTR-9 Outward — ${ym}`, mode: "VOUCHER_TYPE", voucherType: "SALES", ...ymRange })}
                    className="hover:bg-indigo-50/70 cursor-pointer"
                  >
                    <td className="py-1 px-2.5 font-sans underline decoration-indigo-300 underline-offset-2">{ym}</td>
                    <td className="py-1 px-2 text-right">₹{fmtInr(Number(m.taxable))}</td>
                    <td className="py-1 px-2.5 text-right font-bold">₹{fmtInr(Number(m.tax))}</td>
                  </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-slate-900 text-white font-bold cursor-pointer" onClick={() => onDrillDown?.({ title: "GSTR-9 Total Outward Sales", mode: "VOUCHER_TYPE", voucherType: "SALES" })}>
                <tr>
                  <td className="py-1.5 px-2.5 font-sans">TOTAL (Click to Drill)</td>
                  <td className="py-1.5 px-2 text-right">₹{fmtInr(outTaxableTot)}</td>
                  <td className="py-1.5 px-2.5 text-right">₹{fmtInr(outTaxTot)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="rounded-xl border border-slate-200 overflow-x-auto bg-white">
            <div className="px-3 py-2 bg-slate-100 font-bold border-b border-slate-200">Inward ITC Summary (Monthly GSTR-9 Helper — Click Month)</div>
            <table className="w-full text-[11px] font-mono">
              <thead className="bg-slate-50 border-b text-slate-600">
                <tr>
                  <th className="py-1.5 px-2.5 text-left font-sans">Month</th>
                  <th className="py-1.5 px-2 text-right">Taxable ₹</th>
                  <th className="py-1.5 px-2.5 text-right">Input ITC ₹</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {inM.map((m) => {
                  const ym = String(m.month || "");
                  const ymRange = /^\d{4}-\d{2}$/.test(ym)
                    ? {
                        fromDate: `${ym}-01`,
                        toDate: `${ym}-${String(new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate()).padStart(2, "0")}`,
                      }
                    : {};
                  return (
                  <tr
                    key={ym}
                    onClick={() => onDrillDown?.({ title: `GSTR-9 Inward — ${ym}`, mode: "VOUCHER_TYPE", voucherType: "PURCHASE", ...ymRange })}
                    className="hover:bg-emerald-50/70 cursor-pointer"
                  >
                    <td className="py-1 px-2.5 font-sans underline decoration-emerald-400 underline-offset-2">{ym}</td>
                    <td className="py-1 px-2 text-right">₹{fmtInr(Number(m.taxable))}</td>
                    <td className="py-1 px-2.5 text-right font-bold text-emerald-700">₹{fmtInr(Number(m.tax))}</td>
                  </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-slate-900 text-white font-bold cursor-pointer" onClick={() => onDrillDown?.({ title: "GSTR-9 Total Inward Purchases", mode: "VOUCHER_TYPE", voucherType: "PURCHASE" })}>
                <tr>
                  <td className="py-1.5 px-2.5 font-sans">TOTAL (Click to Drill)</td>
                  <td className="py-1.5 px-2 text-right">₹{fmtInr(inTaxableTot)}</td>
                  <td className="py-1.5 px-2.5 text-right text-emerald-300">₹{fmtInr(inTaxTot)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      </div>
    );
  }

  if (subReport === "eway_bill") {
    const missing = (ewb.missingInfo as Array<Record<string, unknown>>) ?? [];
    const noPartB = (ewb.withoutPartB as Array<Record<string, unknown>>) ?? [];
    return (
      <div className="space-y-3 text-xs">
        <div className="grid grid-cols-3 gap-2">
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5"><div className="text-[10px]">Missing Info (&gt;₹50k)</div><div className="font-mono text-base font-bold">{missing.length}</div></div>
          <div className="rounded-lg border border-sky-200 bg-sky-50 p-2.5"><div className="text-[10px]">Without Part B</div><div className="font-mono text-base font-bold">{noPartB.length}</div></div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5"><div className="text-[10px]">Total EWB Generated</div><div className="font-mono text-base font-bold">{String(ewb.generatedCount || 0)}</div></div>
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-[11px]">
            <thead className="bg-slate-100 border-b"><tr><th className="py-1.5 px-2 text-left">Date / Vch</th><th className="py-1.5 px-2 text-left">Party / GSTIN</th><th className="py-1.5 px-2 text-right">Amount</th><th className="py-1.5 px-2 text-right">Issue</th><th className="py-1.5 px-2 text-right">Actions</th></tr></thead>
            <tbody className="divide-y divide-slate-100 font-mono">
              {[...missing.map((m) => ({ ...m, issue: "Missing EWB Info" })), ...noPartB.map((m) => ({ ...m, issue: "Part B Pending" }))].map((r: Record<string, unknown>, i) => (
                <tr key={`${String(r.id || i)}_${i}`} onClick={() => onOpenVoucher(String(r.id), "alter")} className="hover:bg-indigo-50/40 cursor-pointer">
                  <td className="py-1.5 px-2">{String(r.postingDate)} • {String(r.voucherNumber)}</td>
                  <td className="py-1.5 px-2 font-sans">{String(r.partyName)} <span className="font-mono text-[10px]">{String(r.gstin)}</span></td>
                  <td className="py-1.5 px-2 text-right">₹{fmtInr(Number(r.totalAmount))}</td>
                  <td className="py-1.5 px-2 text-right text-amber-800 font-sans font-bold">{String(r.issue)}</td>
                  <td className="py-1.5 px-2 text-right whitespace-nowrap font-sans" onClick={(e) => e.stopPropagation()}>
                    <div className="inline-flex items-center gap-1">
                      <button type="button" onClick={() => onOpenVoucher(String(r.id), "alter")} className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-950">Alter</button>
                      <button type="button" disabled={statBusyId === String(r.id)} onClick={() => void handleStatVoucherAction("cancel", String(r.id), String(r.voucherNumber || ""))} className="rounded border border-orange-300 bg-orange-50 px-1.5 py-0.5 text-[10px] font-bold text-orange-900 disabled:opacity-40">Cancel</button>
                      <button type="button" disabled={statBusyId === String(r.id)} onClick={() => void handleStatVoucherAction("delete", String(r.id), String(r.voucherNumber || ""))} className="rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-800 disabled:opacity-40">Del</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (subReport === "gst_challan_recon") {
    return (
      <div className="overflow-x-auto rounded-xl border border-slate-200 text-xs">
        <table className="w-full text-[11px] font-mono">
          <thead className="bg-slate-100 border-b text-slate-700">
            <tr>
              <th className="py-2 px-2 text-left">Date / Party</th>
              <th className="py-2 px-2 text-left">CPIN</th>
              <th className="py-2 px-2 text-left">CIN</th>
              <th className="py-2 px-2 text-left">BRN / UTR</th>
              <th className="py-2 px-2 text-right">Amount</th>
              <th className="py-2 px-2 text-right">Save</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {challans.map((c) => {
              const id = String(c.bankAllocId);
              const d = challanDraft[id] ?? { cpin: String(c.cpin || ""), cin: String(c.cin || ""), brnUtr: String(c.brnUtr || ""), bankersDate: String(c.paymentDate || "") };
              return (
                <tr key={id}>
                  <td className="py-1.5 px-2 font-sans">{String(c.date)} • {String(c.particulars)}</td>
                  <td className="py-1.5 px-2"><input value={d.cpin} onChange={(e) => setChallanDraft({ ...challanDraft, [id]: { ...d, cpin: e.target.value } })} className="border rounded px-1.5 py-0.5 w-28" /></td>
                  <td className="py-1.5 px-2"><input value={d.cin} onChange={(e) => setChallanDraft({ ...challanDraft, [id]: { ...d, cin: e.target.value } })} className="border rounded px-1.5 py-0.5 w-28" /></td>
                  <td className="py-1.5 px-2"><input value={d.brnUtr} onChange={(e) => setChallanDraft({ ...challanDraft, [id]: { ...d, brnUtr: e.target.value } })} className="border rounded px-1.5 py-0.5 w-28" /></td>
                  <td className="py-1.5 px-2 text-right">₹{fmtInr(Number(c.amount))}</td>
                  <td className="py-1.5 px-2 text-right"><button type="button" onClick={() => void saveChallanRow(c)} className="rounded bg-[#4c3cce] text-white px-2 py-0.5 font-sans font-semibold">Save</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  if (subReport === "gst_utilities") {
    const uQ = utilSearch.trim().toLowerCase();
    const partiesAll = ((util.validateParties as Array<Record<string, unknown>>) ?? []).filter(
      (p) => (!exceptionsOnly || Boolean(p.isException)) && (!uQ || `${p.name || ""} ${p.gstin || ""} ${p.pan || ""}`.toLowerCase().includes(uQ))
    );
    const units = (util.units as Array<Record<string, unknown>>) ?? [];
    const rateItemsAll = ((util.gstRateSetupItems as Array<Record<string, unknown>>) ?? []).filter(
      (it) => !uQ || `${it.name || ""} ${it.hsnSac || ""}`.toLowerCase().includes(uQ)
    );
    const UTIL_PAGE = 50;
    const activeTotal = utilTab === "rates" ? rateItemsAll.length : partiesAll.length;
    const totalUtilPages = Math.max(1, Math.ceil(activeTotal / UTIL_PAGE));
    const safeUtilPage = Math.min(utilPage, totalUtilPages - 1);
    const parties = partiesAll.slice(safeUtilPage * UTIL_PAGE, (safeUtilPage + 1) * UTIL_PAGE);
    const rateItems = rateItemsAll.slice(safeUtilPage * UTIL_PAGE, (safeUtilPage + 1) * UTIL_PAGE);
    return (
      <div className="space-y-3 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: "validate", label: "Validate Party GSTIN/UIN" },
            { id: "rates", label: "GST Rate Setup" },
            { id: "uqc", label: "Map UoM - UQC" },
          ].map((b) => (
            <button key={b.id} type="button" onClick={() => { setUtilTab(b.id as typeof utilTab); setUtilPage(0); }} className={`rounded-lg px-3 py-1.5 font-semibold border ${utilTab === b.id ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white border-slate-300"}`}>{b.label}</button>
          ))}
          {utilTab !== "uqc" && (
            <>
              <input
                value={utilSearch}
                onChange={(e) => { setUtilSearch(e.target.value); setUtilPage(0); }}
                placeholder={utilTab === "rates" ? "Search item / HSN..." : "Search party / GSTIN / PAN..."}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] w-48"
              />
              <span className="text-[10px] text-slate-500">Page {safeUtilPage + 1}/{totalUtilPages} ({activeTotal})</span>
              <button type="button" disabled={safeUtilPage <= 0} onClick={() => setUtilPage((p) => Math.max(0, p - 1))} className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] disabled:opacity-40">←</button>
              <button type="button" disabled={safeUtilPage >= totalUtilPages - 1} onClick={() => setUtilPage((p) => Math.min(totalUtilPages - 1, p + 1))} className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] disabled:opacity-40">→</button>
            </>
          )}
          {utilTab === "validate" && (
            <label className="ml-auto flex items-center gap-1.5 font-semibold cursor-pointer">
              <input type="checkbox" checked={exceptionsOnly} onChange={(e) => { setExceptionsOnly(e.target.checked); setUtilPage(0); }} />
              Exceptions Only (F8)
            </label>
          )}
        </div>
        {utilTab === "validate" && (
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-100 border-b"><tr><th className="py-2 px-2 text-left">Party</th><th className="py-2 px-2 text-left">State / Type</th><th className="py-2 px-2 text-left">GSTIN/UIN</th><th className="py-2 px-2 text-left">PAN/IT</th><th className="py-2 px-2 text-right">Status</th></tr></thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {parties.slice(0, 120).map((p) => (
                  <tr key={String(p.partyId)}>
                    <td className="py-1.5 px-2 font-sans font-semibold">{String(p.name)}</td>
                    <td className="py-1.5 px-2 font-sans">{String(p.state || "—")} • {String(p.registrationType)}</td>
                    <td className="py-1.5 px-2">{String(p.gstin || "—")}</td>
                    <td className="py-1.5 px-2 text-[#4c3cce]">{String(p.pan || "—")}</td>
                    <td className="py-1.5 px-2 text-right">{p.isException ? <span className="text-rose-700 font-bold">Exception</span> : <span className="text-emerald-700 font-bold">OK</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {utilTab === "uqc" && (
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-100 border-b"><tr><th className="py-2 px-3 text-left">Symbol</th><th className="py-2 px-3 text-left">Formal Name</th><th className="py-2 px-3 text-left">Unit Quantity Code (UQC)</th></tr></thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                {units.map((u) => (
                  <tr key={String(u.id)}>
                    <td className="py-1.5 px-3 font-bold">{String(u.symbol)}</td>
                    <td className="py-1.5 px-3 font-sans">{String(u.formalName)}</td>
                    <td className="py-1.5 px-3">
                      <select
                        value={String(u.uqcCode || "")}
                        onChange={(e) => void updateUqc(String(u.id), e.target.value)}
                        className="rounded border px-2 py-1"
                      >
                        {Array.from(
                          new Set([
                            ...(u.uqcCode ? [String(u.uqcCode)] : []),
                            "PCS-PIECES",
                            "NOS-NUMBERS",
                            "KGS-KILOGRAMS",
                            "BOX-BOX",
                            "CTN-CARTONS",
                            "SET-SETS",
                            "MTR-METRES",
                            "DOZ-DOZENS",
                            "PAC-PACKS",
                          ])
                        ).map((code) => (
                          <option key={code} value={code}>{code}</option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {utilTab === "rates" && (
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-[11px] font-mono">
              <thead className="bg-slate-100 border-b"><tr><th className="py-2 px-3 text-left font-sans">Item / Master</th><th className="py-2 px-2 text-left">Applicable From</th><th className="py-2 px-2 text-left">Taxability</th><th className="py-2 px-2 text-right">GST Rate</th><th className="py-2 px-3 text-left">HSN/SAC</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {rateItems.slice(0, 120).map((it) => (
                  <tr key={String(it.id)}>
                    <td className="py-1.5 px-3 font-sans font-semibold">{String(it.name)}</td>
                    <td className="py-1.5 px-2">{String(it.effectiveFrom)}</td>
                    <td className="py-1.5 px-2 font-sans">{String(it.taxability)}</td>
                    <td className="py-1.5 px-2 text-right font-bold">{String(it.gstRate)}%</td>
                    <td className="py-1.5 px-3">{String(it.hsnSac || "—")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  }

  // Reconciliation / IMS / Reverse Charge overview
  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
      {(["gstr1", "gstr2a", "gstr2b"] as const).map((k) => {
        const b = recon[k] ?? {};
        return (
          <div key={k} className="rounded-xl border border-slate-200 p-3 space-y-1.5">
            <div className="font-bold uppercase text-slate-900">{k.toUpperCase()} Reconciliation</div>
            <div className="flex justify-between font-mono text-[11px]"><span className="font-sans">Reconciled</span><span className="text-emerald-700 font-bold">{String(b.reconciled || 0)}</span></div>
            <div className="flex justify-between font-mono text-[11px]"><span className="font-sans">Only in Books</span><span className="text-amber-700 font-bold">{String(b.booksOnly || 0)}</span></div>
            <div className="flex justify-between font-mono text-[11px]"><span className="font-sans">Only on Portal</span><span className="text-sky-700 font-bold">{String(b.portalOnly || 0)}</span></div>
            <div className="flex justify-between font-mono text-[11px]"><span className="font-sans">Uncertain</span><span className="text-rose-700 font-bold">{String(b.uncertain || 0)}</span></div>
          </div>
        );
      })}
      <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 space-y-1">
        <div className="font-bold text-slate-900">IMS Inward Supplies</div>
        <div className="font-mono text-[11px]">Total: {String(ims.total || 0)} • Pending: {String(ims.pending || 0)} • Accepted: {String(ims.accepted || 0)}</div>
      </div>
      <div className="rounded-xl border border-slate-200 p-3 space-y-1">
        <div className="font-bold text-slate-900">Reverse Charge Supplies</div>
        <div className="font-mono text-[11px]">Total: ₹{fmtInr(rcm.totalLiability)} • Booked: ₹{fmtInr(rcm.booked)} • Balance: ₹{fmtInr(rcm.balanceToBook)}</div>
      </div>
    </div>
  );
}

export function ExchangeHubModal({
  tenantId,
  retPeriod,
  onClose,
  onStatus,
}: {
  tenantId: string;
  retPeriod: string;
  onClose: () => void;
  onStatus: (msg: string) => void;
}) {
  const [returnType, setReturnType] = useState<"ALL" | "GSTR1" | "GSTR2A" | "GSTR2B" | "GSTR3B">("GSTR2B");
  const [fallbackPeriod] = useState(() => {
    const nowD = new Date(Date.now() + 330 * 60_000);
    return `${String(nowD.getUTCMonth() + 1).padStart(2, "0")}${nowD.getUTCFullYear()}`;
  });
  const [period, setPeriod] = useState(retPeriod || fallbackPeriod);
  const [qrmpIff, setQrmpIff] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [onClose]);

  async function runExport(target: "gstr1" | "gstr3b") {
    setBusy(true);
    try {
      const res = await fetch(`/api/accounting/display-reports?tenantId=${encodeURIComponent(tenantId)}&mode=gst_suite&retPeriod=${encodeURIComponent(period)}`, { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        downloadJson(`${target.toUpperCase()}_${period}.json`, json[target] ?? {});
        onStatus(`Exported offline ${target.toUpperCase()} JSON for ${period}.`);
      } else {
        onStatus(`Export failed (${res.status}): ${String(json.error || "Report unavailable")}`);
      }
    } catch (err) {
      onStatus(`Export failed: ${err instanceof Error ? err.message : "Network error"}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Exchange Hub" className="fixed inset-0 z-[75] bg-slate-950/60 flex items-center justify-center p-4">
      <div className="w-full max-w-xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden text-xs">
        <div className="px-4 py-3 bg-[#1c1f2e] text-white flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold flex items-center gap-1.5"><ShieldCheck className="h-4 w-4 text-emerald-400" /> Exchange Hub — Connected GST &amp; Banking</h3>
            <div className="text-[10px] text-slate-300">Export offline JSON, recompute GSTR-2B, IMS &amp; e-Way Bill sync</div>
          </div>
          <button type="button" onClick={onClose} aria-label="Close Exchange Hub" title="Close"><X className="h-4 w-4" /></button>
        </div>
        <div className="p-4 space-y-3">
          <div className="grid grid-cols-2 gap-2.5">
            <label className="space-y-1">
              <span className="font-semibold">Return Type</span>
              <select value={returnType} onChange={(e) => setReturnType(e.target.value as typeof returnType)} className="w-full rounded border px-2 py-1.5">
                <option value="ALL">All Returns</option>
                <option value="GSTR1">GSTR-1</option>
                <option value="GSTR2A">GSTR-2A</option>
                <option value="GSTR2B">GSTR-2B</option>
                <option value="GSTR3B">GSTR-3B</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-semibold">Return Period (MMYYYY)</span>
              <input value={period} onChange={(e) => setPeriod(e.target.value)} className="w-full rounded border px-2 py-1.5 font-mono" />
            </label>
          </div>
          <label className="flex items-center gap-2 font-semibold cursor-pointer">
            <input type="checkbox" checked={qrmpIff} onChange={(e) => setQrmpIff(e.target.checked)} />
            Download Returns for QRMP / IFF
          </label>
          <div className="grid grid-cols-2 gap-2 pt-2">
            <button type="button" disabled={busy} onClick={() => void runExport("gstr1")} className="flex items-center justify-center gap-1.5 rounded-lg bg-[#4c3cce] text-white py-2 font-semibold">
              <Upload className="h-3.5 w-3.5" /> Export GSTR-1 Offline
            </button>
            <button type="button" disabled={busy} onClick={() => void runExport("gstr3b")} className="flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 text-white py-2 font-semibold">
              <Download className="h-3.5 w-3.5" /> Export GSTR-3B Offline
            </button>
            <button type="button" onClick={() => onStatus(`Open GST Workspace → GSTR-2B / IMS tab to recompute ${period} via connected GSP.`)} className="flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white py-2 font-semibold">
              <RefreshCw className="h-3.5 w-3.5" /> Recompute GSTR-2B
            </button>
            <a href="https://services.gst.gov.in" target="_blank" rel="noreferrer" className="flex items-center justify-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 text-[#4c3cce] py-2 font-semibold">
              <ExternalLink className="h-3.5 w-3.5" /> Open GST Portal
            </a>
          </div>
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-[11px] text-emerald-800 flex items-center gap-1.5">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> IMS Inward Invoices download/upload actions connect via your authorized GSP key inside GST Workspace.
          </div>
        </div>
      </div>
    </div>
  );
}
