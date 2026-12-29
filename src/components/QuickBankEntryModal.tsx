"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, ArrowDownLeft, ArrowUpRight, CheckCircle2, Landmark, Loader2, Search, X } from "lucide-react";
import type { Entity, GlAccount } from "@/db/schema";

type BankEntryMode = "PAYMENT" | "RECEIPT" | "CONTRA";

const PAYMENT_MODES = ["NEFT", "RTGS", "IMPS", "UPI", "Cheque", "Cash", "Wire / SWIFT Transfer"];
const CURRENCIES = [
  { code: "INR", symbol: "₹", defaultRate: 1 },
  { code: "USD", symbol: "$", defaultRate: 85.5 },
  { code: "EUR", symbol: "€", defaultRate: 92.0 },
  { code: "GBP", symbol: "£", defaultRate: 108.0 },
  { code: "CNY", symbol: "¥", defaultRate: 11.8 },
  { code: "AED", symbol: "د.إ", defaultRate: 23.28 },
];

function todayIst(): string {
  const d = new Date(Date.now() + 330 * 60_000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function isBankOrCashAccount(a: GlAccount): boolean {
  if (a.is_bank_account) return true;
  const txt = `${a.parent_group_name || ""} ${a.sub_group || ""} ${a.name || ""}`;
  return /\b(bank|cash|hdfc|icici|sbi|axis|kotak|yes bank|pnb|bob|overdraft|od a\/c|cc a\/c)\b/i.test(txt);
}

function isCashOnlyAccount(a: GlAccount): boolean {
  const grp = `${a.parent_group_name || ""} ${a.sub_group || ""}`.toLowerCase();
  const nm = `${a.name || ""}`.toLowerCase();
  if (/cash\s*credit|cc\s*a\/c|cash\s*back|cashback|cash\s*discount|cash\s*sales|cash\s*purchase/.test(`${grp} ${nm}`)) return false;
  if (/cash[\s-]*in[\s-]*hand/.test(grp)) return true;
  if (a.is_bank_account) return false;
  return /\bcash\b/.test(nm) && !/\bbank\b/.test(nm);
}

function fmtInr(n: number): string {
  return Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function QuickBankEntryModal({
  open,
  onClose,
  tenantId,
  entities,
  defaultEntityId,
  accounts,
  preset,
  onSaved,
  onReload,
}: {
  open: boolean;
  onClose: () => void;
  tenantId: string;
  entities: Entity[];
  defaultEntityId: string;
  accounts: GlAccount[];
  preset?: { entryMode?: BankEntryMode; entityId?: string; counterpartyAccountId?: string; narration?: string; defaultPaymentMode?: string } | null;
  onSaved: (message: string) => void;
  onReload: () => Promise<void>;
}) {
  const [entryMode, setEntryMode] = useState<BankEntryMode>("PAYMENT");
  const [entityId, setEntityId] = useState<string>("");
  const [postingDate, setPostingDate] = useState<string>(() => todayIst());
  const [bankAccountId, setBankAccountId] = useState<string>("");
  const [counterpartyAccountId, setCounterpartyAccountId] = useState<string>("");
  const [cpSearch, setCpSearch] = useState<string>("");
  const [amountInput, setAmountInput] = useState<string>("");
  const [currencyCode, setCurrencyCode] = useState<string>("INR");
  const [exchangeRateInput, setExchangeRateInput] = useState<string>("1");
  const [fxLoading, setFxLoading] = useState(false);
  const [paymentMode, setPaymentMode] = useState<string>("NEFT");
  const [refNo, setRefNo] = useState<string>("");
  const [narration, setNarration] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [lastSavedMsg, setLastSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const presetEnt = preset?.entityId && entities.some((e) => e.id === preset.entityId) ? preset.entityId : "";
    const initialEnt =
      presetEnt ||
      (defaultEntityId && defaultEntityId !== "ALL" && entities.some((e) => e.id === defaultEntityId)
        ? defaultEntityId
        : entities.find((e) => e.entity_role === "SUBSIDIARY")?.id || entities[0]?.id || "");
    setEntityId(initialEnt);
    if (preset?.entryMode) setEntryMode(preset.entryMode);
    if (preset?.defaultPaymentMode) setPaymentMode(preset.defaultPaymentMode);
    if (preset?.counterpartyAccountId) setCounterpartyAccountId(preset.counterpartyAccountId);
    if (preset?.narration) setNarration(preset.narration);
    setPostingDate(todayIst());
    setErrMsg(null);
    setLastSavedMsg(null);
  }, [open, defaultEntityId, entities, preset]);

  const entityAccounts = useMemo(
    () => accounts.filter((a) => !a.entity_id || a.entity_id === entityId),
    [accounts, entityId]
  );

  const bankAccounts = useMemo(() => {
    const matched = entityAccounts.filter(isBankOrCashAccount);
    return matched.length > 0 ? matched : entityAccounts;
  }, [entityAccounts]);

  useEffect(() => {
    if (!open) return;
    if (!bankAccounts.some((b) => b.id === bankAccountId)) {
      const cashHit = (preset?.defaultPaymentMode || paymentMode) === "Cash" ? bankAccounts.find(isCashOnlyAccount) : null;
      setBankAccountId(cashHit?.id || bankAccounts[0]?.id || "");
    }
  }, [open, bankAccounts, bankAccountId, preset?.defaultPaymentMode, paymentMode]);

  const counterpartyCandidates = useMemo(() => {
    const pool = entryMode === "CONTRA" ? bankAccounts : entityAccounts;
    const q = cpSearch.trim().toLowerCase();
    return pool
      .filter((a) => a.id !== bankAccountId)
      .filter((a) =>
        !q
          ? true
          : `${a.name} ${a.parent_group_name || ""} ${a.sub_group || ""} ${a.gl_code || ""}`
              .toLowerCase()
              .includes(q)
      )
      .slice(0, 60);
  }, [entryMode, bankAccounts, entityAccounts, bankAccountId, cpSearch]);

  const selectedBank = bankAccounts.find((a) => a.id === bankAccountId) || null;
  const selectedCp = entityAccounts.find((a) => a.id === counterpartyAccountId) || null;

  const fxAmount = Number(amountInput) || 0;
  const fxRate = currencyCode === "INR" ? 1 : Math.max(0.0001, Number(exchangeRateInput) || 1);
  const inrTotal = Number((fxAmount * fxRate).toFixed(2));

  const drAcc = entryMode === "PAYMENT" ? selectedCp : entryMode === "RECEIPT" ? selectedBank : selectedCp;
  const crAcc = entryMode === "PAYMENT" ? selectedBank : entryMode === "RECEIPT" ? selectedCp : selectedBank;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [open, onClose]);

  async function fetchAs11Rate(code: string) {
    if (!code || code === "INR") {
      setExchangeRateInput("1");
      return;
    }
    setFxLoading(true);
    try {
      const qs = new URLSearchParams({ from: code, to: "INR", date: postingDate, tenantId });
      const res = await fetch(`/api/forex/as11-rate?${qs.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (res.ok && Number(json.rate) > 0) {
        setExchangeRateInput(Number(json.rate).toFixed(4));
      }
    } catch {
      // keep manual rate
    } finally {
      setFxLoading(false);
    }
  }

  async function submitEntry(keepOpen: boolean) {
    setErrMsg(null);
    setLastSavedMsg(null);
    if (!entityId) return setErrMsg("Please select a company.");
    if (!selectedBank) return setErrMsg("Please select a Bank / Cash account.");
    if (!selectedCp) {
      return setErrMsg(
        entryMode === "CONTRA"
          ? "Please select the destination Bank / Cash account."
          : "Please select the Party / Expense / Income ledger."
      );
    }
    if (selectedBank.id === selectedCp.id) return setErrMsg("Bank and Counterparty account cannot be the same.");
    if (inrTotal <= 0) return setErrMsg("Please enter a valid positive amount.");

    const drId = entryMode === "RECEIPT" ? selectedBank.id : selectedCp.id;
    const crId = entryMode === "RECEIPT" ? selectedCp.id : selectedBank.id;
    const finalNarration =
      narration.trim() ||
      `${entryMode === "PAYMENT" ? "Paid to" : entryMode === "RECEIPT" ? "Received from" : "Transferred to"} ${selectedCp.name} via ${paymentMode}${refNo.trim() ? ` (Ref: ${refNo.trim()})` : ""}${currencyCode !== "INR" ? ` [${currencyCode} ${fxAmount.toFixed(2)} @ ₹${fxRate.toFixed(4)}]` : ""}`;

    setSaving(true);
    try {
      const res = await fetch("/api/accounting/vouchers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId,
          voucherType: entryMode,
          status: "POSTED",
          postingDate,
          partyName: selectedCp.name,
          narration: finalNarration,
          taxableAmount: inrTotal,
          gstAmount: 0,
          tdsAmount: 0,
          currencyCode,
          exchangeRate: fxRate,
          forexAmount: currencyCode !== "INR" ? fxAmount : 0,
          lines: [
            {
              accountId: drId,
              debit: inrTotal,
              credit: 0,
              currencyCode,
              exchangeRate: fxRate,
              forexAmount: currencyCode !== "INR" ? fxAmount : 0,
              description: finalNarration,
            },
            {
              accountId: crId,
              debit: 0,
              credit: inrTotal,
              currencyCode,
              exchangeRate: fxRate,
              forexAmount: currencyCode !== "INR" ? fxAmount : 0,
              description: finalNarration,
            },
          ],
          bankAllocations: [
            {
              bankAccountId: selectedBank.id,
              transactionType: paymentMode,
              paymentFavouring: selectedCp.name,
              instrumentNo: refNo.trim(),
              instrumentDate: postingDate,
              utrRef: refNo.trim(),
              brsStatus: "Pending",
              amount: inrTotal,
              drCr: entryMode === "RECEIPT" ? "DR" : "CR",
            },
          ],
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof json.error === "string" ? json.error : "Failed to save bank entry");
      }
      const vNo = json.voucher?.voucher_number || entryMode;
      const fxSuffix = currencyCode !== "INR" ? ` (${currencyCode} ${fxAmount.toFixed(2)} @ ₹${fxRate.toFixed(2)})` : "";
      const savedText = `Your entry is saved! ${entryMode} ${vNo} — ₹${fmtInr(inrTotal)}${fxSuffix} (${selectedCp.name} ⇄ ${selectedBank.name})`;
      onSaved(savedText);
      await onReload();
      if (keepOpen) {
        setLastSavedMsg(savedText);
        setAmountInput("");
        setRefNo("");
        setNarration("");
      } else {
        onClose();
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : "Bank entry save failed");
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  return (
    <div role="dialog" aria-modal="true" aria-label="Easy Bank and Cash Entry" className="fixed inset-0 z-[95] flex items-center justify-center bg-slate-950/60 p-3">
      <div className="w-full max-w-2xl max-h-[92vh] bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden text-xs">
        <div className="bg-[#1c1f2e] text-white px-5 py-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Landmark className="h-4 w-4 text-emerald-400" />
            <div>
              <div className="font-bold text-sm">Easy Bank / Cash Entry</div>
              <div className="text-[10px] text-slate-300">Fast Payment, Receipt &amp; Contra (Auto-linked to Cash Book, BRS &amp; Double-Entry)</div>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-slate-300 hover:text-white" aria-label="Close bank entry">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {lastSavedMsg && (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2 text-emerald-900 font-semibold flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
              <span>{lastSavedMsg}</span>
            </div>
          )}
          {errMsg && (
            <div className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-rose-800 font-semibold">
              {errMsg}
            </div>
          )}

          {/* 1. Entry Mode Pills */}
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: "PAYMENT", label: "Payment (Out)", sub: "Dr Party · Cr Bank", icon: ArrowUpRight, active: "bg-rose-600 text-white border-rose-600" },
                { id: "RECEIPT", label: "Receipt (In)", sub: "Dr Bank · Cr Party", icon: ArrowDownLeft, active: "bg-emerald-600 text-white border-emerald-600" },
                { id: "CONTRA", label: "Contra (Transfer)", sub: "Bank ↔ Cash / Bank", icon: ArrowLeftRight, active: "bg-[#4c3cce] text-white border-[#4c3cce]" },
              ] as const
            ).map((m) => {
              const Icon = m.icon;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => { setEntryMode(m.id); setCounterpartyAccountId(""); }}
                  className={`rounded-xl border px-3 py-2 text-left transition ${
                    entryMode === m.id ? m.active : "bg-slate-50 border-slate-200 text-slate-700 hover:border-indigo-300"
                  }`}
                >
                  <div className="font-bold flex items-center gap-1"><Icon className="h-3.5 w-3.5" /> {m.label}</div>
                  <div className={`text-[10px] mt-0.5 ${entryMode === m.id ? "opacity-90" : "text-slate-500"}`}>{m.sub}</div>
                </button>
              );
            })}
          </div>

          {/* 2. Company & Date */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Company</label>
              <select
                value={entityId}
                onChange={(e) => { setEntityId(e.target.value); setBankAccountId(""); setCounterpartyAccountId(""); }}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-semibold text-slate-800"
              >
                {entities.map((ent) => (
                  <option key={ent.id} value={ent.id}>
                    {ent.name} ({ent.company_code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Date</label>
              <input
                type="date"
                value={postingDate}
                onChange={(e) => setPostingDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono font-semibold"
              />
            </div>
          </div>

          {/* 3. Bank / Cash Account */}
          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              {entryMode === "PAYMENT" ? "From Bank / Cash Account (Cr)" : entryMode === "RECEIPT" ? "Into Bank / Cash Account (Dr)" : "From Bank / Cash Account (Cr)"}
            </label>
            <select
              value={bankAccountId}
              onChange={(e) => setBankAccountId(e.target.value)}
              className="w-full rounded-lg border border-indigo-300 bg-indigo-50/40 px-2.5 py-2 font-semibold text-slate-900"
            >
              {bankAccounts.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} — {b.parent_group_name || b.sub_group || "Bank/Cash"}
                </option>
              ))}
            </select>
          </div>

          {/* 4. Searchable Party / Counterparty / Expense / Transfer Ledger */}
          <div className="space-y-1.5">
            <label className="block text-[10px] font-bold uppercase text-slate-500">
              {entryMode === "CONTRA" ? "To Bank / Cash Account (Dr)" : entryMode === "PAYMENT" ? "Paid To — Party / Expense Ledger (Dr)" : "Received From — Party / Income Ledger (Cr)"}
            </label>
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2.5" />
              <input
                value={cpSearch}
                onChange={(e) => setCpSearch(e.target.value)}
                placeholder={entryMode === "CONTRA" ? "Search destination bank/cash..." : "Type party, vendor, customer, or expense name..."}
                className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs"
              />
            </div>
            <select
              value={counterpartyAccountId}
              onChange={(e) => setCounterpartyAccountId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-semibold text-slate-900"
            >
              <option value="">— Select {entryMode === "CONTRA" ? "destination bank/cash" : "ledger"} ({counterpartyCandidates.length}) —</option>
              {counterpartyCandidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} — {c.parent_group_name || c.sub_group || c.account_group}
                </option>
              ))}
            </select>
          </div>

          {/* 5. Amount + Optional Multi-Currency */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Currency</label>
              <select
                value={currencyCode}
                onChange={(e) => {
                  const code = e.target.value;
                  setCurrencyCode(code);
                  const spec = CURRENCIES.find((c) => c.code === code);
                  setExchangeRateInput(String(spec?.defaultRate ?? 1));
                  if (code !== "INR") void fetchAs11Rate(code);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-semibold"
              >
                {CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>{c.symbol} {c.code}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Amount ({currencyCode})</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="0.00"
                className="w-full rounded-lg border border-emerald-400 bg-emerald-50/30 px-2.5 py-2 font-mono font-bold text-sm text-slate-900"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                {currencyCode === "INR" ? "INR Equivalent" : `Exch Rate (1 ${currencyCode} = ₹)`}
              </label>
              {currencyCode === "INR" ? (
                <div className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono font-bold text-slate-700">
                  ₹{fmtInr(inrTotal)}
                </div>
              ) : (
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    step="0.0001"
                    min="0.0001"
                    value={exchangeRateInput}
                    onChange={(e) => setExchangeRateInput(e.target.value)}
                    className="w-full min-w-0 rounded-lg border border-amber-400 bg-amber-50/40 px-2 py-2 font-mono font-bold"
                  />
                  <button
                    type="button"
                    disabled={fxLoading}
                    onClick={() => void fetchAs11Rate(currencyCode)}
                    className="shrink-0 rounded-lg border border-amber-400 bg-amber-100 hover:bg-amber-200 px-2 py-2 text-[10px] font-bold text-amber-950 disabled:opacity-50"
                    title="Fetch AS-11 spot rate for posting date"
                  >
                    {fxLoading ? "..." : "AS-11"}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* 6. Mode, Ref/UTR, Narration */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Payment Mode</label>
              <select
                value={paymentMode}
                onChange={(e) => {
                  const nextMode = e.target.value;
                  setPaymentMode(nextMode);
                  if (nextMode === "Cash") {
                    const cashHit = bankAccounts.find(isCashOnlyAccount);
                    if (cashHit) setBankAccountId(cashHit.id);
                  }
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-semibold"
              >
                {PAYMENT_MODES.map((pm) => <option key={pm} value={pm}>{pm}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">UTR / Cheque / Ref No.</label>
              <input
                value={refNo}
                onChange={(e) => setRefNo(e.target.value)}
                placeholder="e.g. UTR123456 or CHQ 00142"
                className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Narration (optional — auto-filled if blank)</label>
            <input
              value={narration}
              onChange={(e) => setNarration(e.target.value)}
              placeholder="Auto-generates clear narration with mode & ref no."
              className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
            />
          </div>

          {/* Live Balanced Double-Entry Preview */}
          {paymentMode === "Cash" && entryMode === "PAYMENT" && inrTotal > 10000 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-semibold text-amber-950">
              ⚠️ Sec 40A(3) Check: Cash payment exceeds ₹10,000 in a day — 100% disallowance risk in Form 3CD Clause 21(d) unless exempted under Rule 6DD.
            </div>
          )}
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div>
              <span className="font-bold text-indigo-800">Dr</span>{" "}
              <span className="font-semibold text-slate-900">{drAcc?.name || "—"}</span>{" "}
              <span className="font-mono font-bold text-indigo-900">₹{fmtInr(inrTotal)}</span>
            </div>
            <span className="text-slate-400 font-bold">⇄</span>
            <div>
              <span className="font-bold text-sky-800">Cr</span>{" "}
              <span className="font-semibold text-slate-900">{crAcc?.name || "—"}</span>{" "}
              <span className="font-mono font-bold text-sky-900">₹{fmtInr(inrTotal)}</span>
            </div>
          </div>
        </div>

        <div className="border-t border-slate-200 bg-slate-50 px-5 py-3 flex flex-wrap items-center justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-semibold text-slate-700 hover:bg-slate-100">
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void submitEntry(true)}
            className="rounded-lg border border-emerald-600 bg-emerald-50 hover:bg-emerald-100 disabled:opacity-50 px-4 py-2 font-bold text-emerald-900 inline-flex items-center gap-1.5"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
            Save &amp; Add Another
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void submitEntry(false)}
            className="rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 px-5 py-2 font-bold text-white inline-flex items-center gap-1.5 shadow-sm"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
            Save {paymentMode === "Cash" ? "Cash Entry" : "Bank Entry"}
          </button>
        </div>
      </div>
    </div>
  );
}
