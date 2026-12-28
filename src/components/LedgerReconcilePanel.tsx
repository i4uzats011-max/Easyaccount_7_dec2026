"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, Copy, Download, FileSpreadsheet, ShieldCheck, Upload } from "lucide-react";
import { csvSafeCell } from "@/lib/csv-safe";
import type { Entity, GlAccount, PartyProfile } from "@/db/schema";
import type { LedgerReconciliationResult } from "@/lib/ledger-reconciliation";

function fmt(n: number) {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function LedgerReconcilePanel({
  tenantId,
  entities,
  defaultEntityId,
  accounts,
  parties,
  defaultMode = "PARTY_LEDGER",
}: {
  tenantId: string;
  entities: Entity[];
  defaultEntityId?: string;
  accounts: GlAccount[];
  parties: PartyProfile[];
  defaultMode?: "PARTY_LEDGER" | "BANK";
}) {
  const [mode, setMode] = useState<"PARTY_LEDGER" | "BANK">(defaultMode);
  const [entityId, setEntityId] = useState<string>(defaultEntityId || "ALL");
  const [targetName, setTargetName] = useState("");
  const [accountId, setAccountId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<(LedgerReconciliationResult & { fileName?: string }) | null>(null);
  const [statusFilter, setStatusFilter] = useState<"ALL" | "MATCHED" | "MISTAKE" | "MISSING_IN_BOOKS" | "EXTRA_IN_BOOKS">("ALL");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  function handleExportReconCsv() {
    if (!result) return;
    const header = ["Status", "Party/Account", "Stmt Date", "Stmt Type (Dr/Cr)", "Stmt Amount", "Stmt Narration", "Books Date", "Books Vch No", "Books Type (Dr/Cr)", "Books Amount", "Diff Amount", "Suggested Fix / Audit Note"];
    const body = result.items.map((it) => [
      it.status,
      targetName || "",
      it.external?.date || "",
      it.external ? (it.external.debit > 0 ? "Dr (Receipt/Debit)" : "Cr (Payment/Credit)") : "",
      it.external ? (it.external.debit || it.external.credit).toFixed(2) : "",
      it.external?.narration || "",
      it.book?.date || "",
      it.book?.voucherNo || "",
      it.book ? (it.book.debit > 0 ? "Dr" : "Cr") : "",
      it.book ? (it.book.debit || it.book.credit).toFixed(2) : "",
      it.amountDiff ? it.amountDiff.toFixed(2) : "0.00",
      it.aiExplanation || "",
    ]);
    const csv = "\uFEFF" + [header, ...body].map((r) => r.map(csvSafeCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Reconciliation_${(targetName || mode).replace(/[^a-zA-Z0-9_-]+/g, "_")}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function handleCopyFixHint(key: string, text: string) {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  }

  async function handleRunReconcile() {
    if (!file) {
      setError("Upload a PDF, Excel (.xlsx/.xls/.csv), or JPG/PNG statement first.");
      return;
    }
    if (!targetName.trim() && !accountId) {
      setError(mode === "BANK" ? "Select a Bank GL account." : "Enter or select a Party / Ledger name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.set("tenantId", tenantId);
      if (entityId && entityId !== "ALL") fd.set("entityId", entityId);
      fd.set("mode", mode);
      fd.set("targetName", targetName.trim());
      if (accountId) fd.set("accountId", accountId);
      fd.set("file", file);
      const res = await fetch("/api/accounting/ledger-reconcile", { method: "POST", body: fd });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Reconciliation failed");
      setResult(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reconciliation error");
    } finally {
      setBusy(false);
    }
  }

  const visibleItems = (result?.items ?? []).filter((item) => {
    if (statusFilter === "ALL") return true;
    if (statusFilter === "MATCHED") return item.status === "MATCHED";
    if (statusFilter === "MISTAKE") {
      return item.status === "SIDE_MISMATCH" || item.status === "AMOUNT_DIFF" || item.status === "DATE_DIFF";
    }
    return item.status === statusFilter;
  });

  const bankAccounts = accounts.filter(
    (a) =>
      (entityId === "ALL" || a.entity_id === entityId) &&
      (a.is_bank_account || /\bbank\b/i.test(`${a.name} ${a.sub_group || ""}`))
  );

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" />
            AI Ledger &amp; Bank Reconciliation Mode (Read-Only Check — No Auto-Posting)
          </h3>
          <p className="text-[11px] text-slate-500">
            Upload a Party Ledger or Bank Statement (PDF, Excel, CSV, JPG/PNG). AI reads narrations, highlights Matched entries in green, and flags Dr/Cr mistakes, amount differences, and missing entries.
          </p>
        </div>
        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 font-semibold">
          <button
            type="button"
            onClick={() => { setMode("PARTY_LEDGER"); setResult(null); }}
            className={`rounded-md px-3 py-1 ${mode === "PARTY_LEDGER" ? "bg-[#4c3cce] text-white" : "text-slate-600"}`}
          >
            Party Ledger Recon
          </button>
          <button
            type="button"
            onClick={() => { setMode("BANK"); setResult(null); }}
            className={`rounded-md px-3 py-1 ${mode === "BANK" ? "bg-[#4c3cce] text-white" : "text-slate-600"}`}
          >
            Bank Statement Recon
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
        <div className="lg:col-span-3">
          <label className="block font-semibold text-slate-600 mb-1">Company Scope</label>
          <select
            value={entityId}
            onChange={(e) => {
              const nextEnt = e.target.value;
              setEntityId(nextEnt);
              if (mode === "BANK") {
                setAccountId("");
                setTargetName("");
              }
            }}
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
          >
            <option value="ALL">All Companies ({entities.length})</option>
            {entities.map((e) => (
              <option key={e.id} value={e.id}>{e.name}</option>
            ))}
          </select>
        </div>

        {mode === "BANK" ? (
          <div className="lg:col-span-4">
            <label className="block font-semibold text-slate-600 mb-1">Bank GL Account</label>
            <select
              value={accountId}
              onChange={(e) => {
                setAccountId(e.target.value);
                const acc = accounts.find((a) => a.id === e.target.value);
                if (acc) setTargetName(acc.name);
              }}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2"
            >
              <option value="">Select Bank Account...</option>
              {bankAccounts.map((a) => (
                <option key={a.id} value={a.id}>{a.name} ({a.gl_code})</option>
              ))}
            </select>
          </div>
        ) : (
          <div className="lg:col-span-4">
            <label className="block font-semibold text-slate-600 mb-1">Party / Ledger Name</label>
            <input
              list="recon-party-list"
              value={targetName}
              onChange={(e) => setTargetName(e.target.value)}
              placeholder="e.g. Demo Vendor Pvt Ltd"
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
            />
            <datalist id="recon-party-list">
              {Array.from(
                new Set(
                  parties
                    .filter((p) => entityId === "ALL" || p.entity_id === entityId)
                    .map((p) => p.name)
                )
              ).map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </div>
        )}

        <div className="lg:col-span-3">
          <label className="block font-semibold text-slate-600 mb-1">Upload PDF / Excel / JPG</label>
          <label className="flex items-center gap-2 rounded-lg border border-dashed border-indigo-300 bg-indigo-50/40 px-2.5 py-1.5 cursor-pointer hover:bg-indigo-50">
            <Upload className="h-3.5 w-3.5 text-[#4c3cce] shrink-0" />
            <span className="truncate text-slate-700">{file ? file.name : "Choose file..."}</span>
            <input
              type="file"
              accept=".pdf,.xlsx,.xls,.csv,.jpg,.jpeg,.png"
              className="hidden"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
        </div>

        <div className="lg:col-span-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleRunReconcile}
            className="w-full rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold py-2 px-3 disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            {busy ? "Checking..." : "Reconcile Now"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {result && (
        <div className="space-y-3">
          <div className={`rounded-lg border px-3 py-2 font-semibold flex items-center gap-2 ${
            result.summary.mistakeCount === 0 && result.summary.missingInBooksCount === 0
              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
              : "border-amber-300 bg-amber-50 text-amber-950"
          }`}>
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{result.aiVerdict}</span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {([
              ["ALL", `All (${result.items.length})`],
              ["MATCHED", `Matched ✓ (${result.summary.matchedCount})`],
              ["MISTAKE", `Mistakes (${result.summary.mistakeCount})`],
              ["MISSING_IN_BOOKS", `Missing in Books (${result.summary.missingInBooksCount})`],
              ["EXTRA_IN_BOOKS", `Extra in Books (${result.summary.extraInBooksCount})`],
            ] as const).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setStatusFilter(k)}
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                  statusFilter === k ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white border-slate-300 text-slate-700"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={handleExportReconCsv}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1 text-[11px] font-semibold text-emerald-800"
          >
            <Download className="h-3.5 w-3.5" /> Export Diff CSV
          </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2">
              <div className="text-[10px] font-bold text-emerald-700 uppercase">Matched (Dr/Cr OK)</div>
              <div className="font-mono font-extrabold text-emerald-950 text-sm">{result.summary.matchedCount}</div>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2">
              <div className="text-[10px] font-bold text-amber-700 uppercase">Dr/Cr / Amt / Date Diff</div>
              <div className="font-mono font-extrabold text-amber-950 text-sm">{result.summary.mistakeCount}</div>
            </div>
            <div className="rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2">
              <div className="text-[10px] font-bold text-rose-700 uppercase">Missing in Books</div>
              <div className="font-mono font-extrabold text-rose-950 text-sm">{result.summary.missingInBooksCount}</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <div className="text-[10px] font-bold text-slate-600 uppercase">Closing Diff</div>
              <div className="font-mono font-extrabold text-slate-900 text-sm">₹{fmt(result.summary.closingDifference)}</div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 max-h-96 overflow-y-auto">
            <table className="w-full text-[11px] min-w-[780px]">
              <thead className="sticky top-0 bg-slate-100 text-slate-700 border-b border-slate-200">
                <tr>
                  <th className="py-2 px-2.5 text-left">Status</th>
                  <th className="py-2 px-2.5 text-left">Statement (Party / Date / Receipt-Pay)</th>
                  <th className="py-2 px-2.5 text-left">Our Books (Voucher / Date / Dr-Cr)</th>
                  <th className="py-2 px-2.5 text-left">Audit Note &amp; 1-Click Fix Hint</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visibleItems.map((it, idx) => (
                  <tr
                    key={idx}
                    className={
                      it.status === "MATCHED"
                        ? "bg-emerald-50/90 border-l-4 border-l-emerald-500"
                        : it.status === "MISSING_IN_BOOKS"
                          ? "bg-rose-50/60"
                          : it.status === "EXTRA_IN_BOOKS"
                            ? "bg-slate-50"
                            : "bg-amber-50/70"
                    }
                  >
                    <td className="py-2 px-2.5 font-bold whitespace-nowrap">
                      <span className={
                        it.status === "MATCHED"
                          ? "text-emerald-800"
                          : it.status === "MISSING_IN_BOOKS"
                            ? "text-rose-700"
                            : it.status === "EXTRA_IN_BOOKS"
                              ? "text-slate-600"
                              : "text-amber-800"
                      }>
                        {it.status === "MATCHED" ? "RECONCILED ✓" : it.status.replace(/_/g, " ")}
                      </span>
                    </td>
                    <td className="py-2 px-2.5">
                      {it.external ? (
                        <div>
                          <div className="font-mono font-semibold flex flex-wrap items-center gap-1.5">
                            <span>{it.external.date}</span>
                            <span className={`rounded px-1 py-0.5 text-[9px] font-bold ${it.external.debit > 0 ? "bg-indigo-100 text-indigo-800" : "bg-emerald-100 text-emerald-800"}`}>
                              {it.external.debit > 0 ? `Dr ₹${fmt(it.external.debit)}` : `Cr ₹${fmt(it.external.credit)}`}
                            </span>
                          </div>
                          <div className="text-slate-600 truncate max-w-[260px]">{it.external.narration}</div>
                        </div>
                      ) : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="py-2 px-2.5">
                      {it.book ? (
                        <div>
                          <div className="font-mono font-semibold flex flex-wrap items-center gap-1.5">
                            <span>{it.book.voucherNo || it.book.date}</span>
                            <span className={`rounded px-1 py-0.5 text-[9px] font-bold ${it.book.debit > 0 ? "bg-indigo-100 text-indigo-800" : "bg-emerald-100 text-emerald-800"}`}>
                              {it.book.debit > 0 ? `Dr ₹${fmt(it.book.debit)}` : `Cr ₹${fmt(it.book.credit)}`}
                            </span>
                          </div>
                          <div className="text-slate-600 truncate max-w-[260px]">{it.book.narration}</div>
                        </div>
                      ) : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="py-2 px-2.5 text-slate-700">
                      <div className="flex items-start justify-between gap-2">
                        <span>{it.aiExplanation}</span>
                        {it.status !== "MATCHED" && (
                          <button
                            type="button"
                            onClick={() =>
                              handleCopyFixHint(
                                `${idx}`,
                                `FIX ${it.status} | Party: ${targetName} | Date: ${it.external?.date || it.book?.date || ""} | Amt: ₹${fmt(it.external ? (it.external.debit || it.external.credit) : (it.book?.debit || it.book?.credit || 0))} | Note: ${it.aiExplanation}`
                              )
                            }
                            className="shrink-0 inline-flex items-center gap-1 rounded border border-indigo-200 bg-white hover:bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-[#4c3cce]"
                            title="Copy voucher correction hint"
                          >
                            <Copy className="h-3 w-3" /> {copiedKey === `${idx}` ? "Copied ✓" : "Copy Fix"}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
