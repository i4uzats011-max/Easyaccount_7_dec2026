"use client";

import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Eye, Globe, ShieldCheck, Sparkles, X } from "lucide-react";
import type { GlAccount } from "@/db/schema";
import { filterTaxLedgersForMode, getDutyEligibleLedgers, pickBestTaxLedgerId } from "@/lib/tax-ledger-selector";
import { lookupHsnByCode } from "@/lib/hsn-catalog";
import { GST_STATE_CODES } from "@/lib/gstin-utils";
import {
  computeGstJournalOrPayment,
  detectSupplyModeFromGstin,
  getNatureSpec,
  GST_NATURE_OPTIONS,
  type GstComputedEntry,
  type GstEntryConfig,
  type GstEntryMode,
  type GstNature,
  type GstPostingShape,
  type GstSupplyMode,
} from "@/lib/gst-journal-payment";

interface GstJournalPaymentConfigModalProps {
  open: boolean;
  mode: GstEntryMode;
  config: GstEntryConfig;
  accounts: GlAccount[];
  entityName?: string;
  entityGstin?: string | null;
  isGstRegistered: boolean;
  onChange: (next: GstEntryConfig) => void;
  onClose: () => void;
  onApply: (config: GstEntryConfig, computed: GstComputedEntry) => void;
  onViewLedger?: (accountId: string, name: string) => void;
}

const RATE_PRESETS = ["0", "5", "12", "18", "28"];

function formatInr(val: number): string {
  return (Number(val) || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function SeeLedgerButton({
  accountId,
  accounts,
  onViewLedger,
  title,
}: {
  accountId: string;
  accounts: GlAccount[];
  onViewLedger?: (accountId: string, name: string) => void;
  title?: string;
}) {
  if (!onViewLedger || !accountId) return null;
  const acc = accounts.find((a) => a.id === accountId);
  if (!acc) return null;
  return (
    <button
      type="button"
      onClick={() => onViewLedger(acc.id, acc.name)}
      title={title || `See Ledger: ${acc.name}`}
      className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1.5 text-[11px] font-semibold text-[#4c3cce] hover:bg-indigo-100"
    >
      <Eye className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">See</span>
    </button>
  );
}

export function GstJournalPaymentConfigModal({
  open,
  mode,
  config,
  accounts,
  entityName,
  entityGstin,
  isGstRegistered,
  onChange,
  onClose,
  onApply,
  onViewLedger,
}: GstJournalPaymentConfigModalProps) {
  const [hsnHint, setHsnHint] = useState<string>("");

  const natures = GST_NATURE_OPTIONS[mode];
  const spec = getNatureSpec(mode, config.nature);
  const isImportEffective = Boolean(config.isImport || config.supplyMode === "IMPORT" || spec.isImport);

  const taxLedgers = useMemo(
    () =>
      filterTaxLedgersForMode({
        accounts,
        isSales: spec.isOutput,
        isImport: isImportEffective,
      }),
    [accounts, spec.isOutput, isImportEffective]
  );

  const dutyLedgers = useMemo(() => getDutyEligibleLedgers(accounts), [accounts]);

  const computed = useMemo(
    () => computeGstJournalOrPayment(config, accounts, isGstRegistered),
    [config, accounts, isGstRegistered]
  );

  if (!open) return null;

  const autoPickTaxLedgers = (next: GstEntryConfig, nextRateStr = next.gstRate): GstEntryConfig => {
    const nextSpec = getNatureSpec(mode, next.nature);
    const nextImport = Boolean(next.isImport || next.supplyMode === "IMPORT" || nextSpec.isImport);
    const rateNum = Number(nextRateStr);
    const validRate = Number.isFinite(rateNum) && rateNum > 0 ? rateNum : 18;
    const isSales = nextSpec.isOutput;
    return {
      ...next,
      cgstLedgerId:
        pickBestTaxLedgerId({
          accounts,
          isSales,
          isImport: false,
          isInterState: false,
          head: "CGST",
          rate: validRate,
        }) || next.cgstLedgerId,
      sgstLedgerId:
        pickBestTaxLedgerId({
          accounts,
          isSales,
          isImport: false,
          isInterState: false,
          head: "SGST",
          rate: validRate,
        }) || next.sgstLedgerId,
      igstLedgerId:
        pickBestTaxLedgerId({
          accounts,
          isSales,
          isImport: nextImport,
          isInterState: true,
          head: "IGST",
          rate: validRate,
        }) || next.igstLedgerId,
    };
  };

  const handleNatureChange = (natureId: GstNature) => {
    const nextSpec = getNatureSpec(mode, natureId);
    const nextIsSales = nextSpec.isOutput;
    const primaryFallback = nextIsSales
      ? accounts.find((a) => a.account_group === "INCOME")?.id ?? config.primaryLedgerId
      : accounts.find((a) => a.account_group === "EXPENSE" && !/bank\s*charges|depreciation|round/i.test(a.name))?.id ??
        accounts.find((a) => a.account_group === "EXPENSE")?.id ??
        config.primaryLedgerId;
    const next: GstEntryConfig = {
      ...config,
      nature: natureId,
      supplyMode: nextSpec.defaultSupply,
      postingShape: nextSpec.defaultShape,
      isImport: nextSpec.isImport,
      isRcm: nextSpec.isRcm,
      isEligibleForItc: !nextSpec.isOutput && nextSpec.id !== "ITC_REVERSAL",
      placeOfSupply: nextSpec.isImport ? "Outside India (Import)" : config.placeOfSupply,
      primaryLedgerId: nextSpec.isOutput !== spec.isOutput ? primaryFallback : config.primaryLedgerId,
    };
    onChange(autoPickTaxLedgers(next));
  };

  const handleSupplyModeChange = (sm: GstSupplyMode) => {
    const next: GstEntryConfig = {
      ...config,
      supplyMode: sm,
      isImport: sm === "IMPORT",
      placeOfSupply: sm === "IMPORT" ? "Outside India (Import)" : config.placeOfSupply === "Outside India (Import)" ? "" : config.placeOfSupply,
    };
    onChange(autoPickTaxLedgers(next));
  };

  const handleHsnChange = (raw: string) => {
    const clean = raw.replace(/[^0-9A-Za-z]/g, "").slice(0, 10);
    let nextRate = config.gstRate;
    const hit = clean.length >= 4 ? lookupHsnByCode(clean) : null;
    if (hit) {
      setHsnHint(`${hit.hsn}: ${hit.description} (Default ${hit.gstRate}%)`);
      if (Number.isFinite(hit.gstRate) && hit.gstRate >= 0) {
        nextRate = String(hit.gstRate);
      }
    } else {
      setHsnHint("");
    }
    const next: GstEntryConfig = { ...config, hsnSac: clean, gstRate: nextRate };
    onChange(nextRate !== config.gstRate ? autoPickTaxLedgers(next, nextRate) : next);
  };

  const handleGstinChange = (raw: string) => {
    const clean = raw.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 15);
    const det = detectSupplyModeFromGstin(clean, entityGstin);
    const next: GstEntryConfig = {
      ...config,
      partyGstin: clean,
      placeOfSupply: !isImportEffective && det.stateName ? det.stateName : config.placeOfSupply,
      supplyMode:
        !isImportEffective && det.supplyMode ? det.supplyMode : config.supplyMode,
    };
    onChange(next);
  };

  const handleRateChange = (rateStr: string) => {
    const next = { ...config, gstRate: rateStr };
    onChange(autoPickTaxLedgers(next, rateStr));
  };

  const ledgerName = (id: string) => accounts.find((a) => a.id === id)?.name || "— Select Ledger —";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[92vh] flex flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-gradient-to-r from-[#3f31b8] to-[#5c4ee5] px-5 py-3.5 text-white flex items-center justify-between gap-3 shrink-0">
          <div>
            <div className="flex items-center gap-2 font-bold text-sm">
              <Sparkles className="h-4 w-4 text-amber-300" />
              {mode === "JOURNAL" ? "GST / Import Journal Configuration" : "GST / Import Payment Configuration"}
              {isImportEffective && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/25 border border-amber-300/60 px-2 py-0.5 text-[10px] font-bold text-amber-100">
                  <Globe className="h-3 w-3" /> IMPG • 100% IGST
                </span>
              )}
            </div>
            <p className="text-[11px] text-indigo-100 mt-0.5">
              {entityName ? `${entityName} • ` : ""}Configure HSN/SAC, GST Rate, Taxable Value, GST Ledgers &amp; Import BOE — auto-generates balanced Dr/Cr lines.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-white/10 p-1.5 hover:bg-white/20"
            title="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4">
          {!isGstRegistered && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
              <span>
                Selected company is currently <strong>Non-GST</strong>. To post GST tax amounts &gt; ₹0, switch to a GST-registered company (you can still configure Non-GST / 0% entries here).
              </span>
            </div>
          )}

          {/* Row 1: Nature, Supply Type, Posting Shape */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3">
            <div className="md:col-span-6">
              <label className="block font-semibold text-slate-700 mb-1">
                {mode === "JOURNAL" ? "GST Journal Type / Nature" : "GST Payment Type / Nature"}
              </label>
              <select
                value={config.nature}
                onChange={(e) => handleNatureChange(e.target.value as GstNature)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-semibold text-slate-800"
              >
                {natures.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-slate-500 mt-1">{spec.description}</p>
            </div>

            <div className="md:col-span-3">
              <label className="block font-semibold text-slate-700 mb-1">Supply / Tax Type</label>
              <div className="grid grid-cols-3 rounded-lg border border-slate-300 bg-white overflow-hidden">
                {(
                  [
                    { id: "INTRA", label: "CGST+SGST" },
                    { id: "INTER", label: "IGST" },
                    { id: "IMPORT", label: "Import" },
                  ] as Array<{ id: GstSupplyMode; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSupplyModeChange(opt.id)}
                    className={`py-2 px-1 text-[10px] font-bold transition ${
                      (isImportEffective ? "IMPORT" : config.supplyMode) === opt.id
                        ? opt.id === "IMPORT"
                          ? "bg-amber-500 text-white"
                          : "bg-[#4c3cce] text-white"
                        : "text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <label className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.isRcm || spec.isRcm}
                  disabled={spec.isRcm}
                  onChange={(e) => onChange({ ...config, isRcm: e.target.checked })}
                />
                Reverse Charge (RCM)
              </label>
            </div>

            <div className="md:col-span-3">
              <label className="block font-semibold text-slate-700 mb-1">Posting Mode</label>
              <div className="grid grid-cols-2 rounded-lg border border-slate-300 bg-white overflow-hidden">
                {(
                  [
                    { id: "TAXABLE_PLUS_GST", label: "Taxable+GST" },
                    { id: "GST_ONLY", label: "GST Only" },
                  ] as Array<{ id: GstPostingShape; label: string }>
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={spec.id === "GSTR2B_RECLASS" || spec.id === "ITC_REVERSAL" || spec.id === "GST_CHALLAN_PAYMENT" || spec.id === "RCM_TAX_PAYMENT"}
                    onClick={() => onChange({ ...config, postingShape: opt.id })}
                    className={`py-2 px-1 text-[10px] font-bold transition disabled:opacity-50 ${
                      config.postingShape === opt.id
                        ? "bg-[#4c3cce] text-white"
                        : "text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <p className="text-[10px] text-slate-500 mt-1">
                {config.postingShape === "TAXABLE_PLUS_GST"
                  ? "Posts Taxable + GST legs"
                  : "Posts only GST / Duty leg"}
              </p>
            </div>
          </div>

          {/* Row 2: Party, Optional GSTIN, Invoice/Ref No, Invoice Date, POS */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Party / Vendor Name</label>
              <input
                value={config.partyName}
                onChange={(e) => onChange({ ...config, partyName: e.target.value })}
                placeholder="e.g. Supplier / Customer / Customs"
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-600 mb-1">
                Party GSTIN <span className="font-normal text-slate-400">(Optional)</span>
              </label>
              <input
                value={config.partyGstin}
                onChange={(e) => handleGstinChange(e.target.value)}
                placeholder="15-char GSTIN (optional)"
                maxLength={15}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono uppercase"
              />
              {computed.partyPan && (
                <div className="text-[10px] text-emerald-700 mt-0.5 font-mono">
                  PAN: {computed.partyPan} {computed.detectedStateName ? `• ${computed.detectedStateName}` : ""}
                </div>
              )}
            </div>
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Tax Invoice / Bill / Ref No.</label>
              <input
                value={config.referenceNo}
                onChange={(e) => onChange({ ...config, referenceNo: e.target.value })}
                placeholder="INV-001 / Bill / CPIN"
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Invoice / Bill Date</label>
              <input
                type="date"
                value={config.referenceDate}
                onChange={(e) => onChange({ ...config, referenceDate: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Place of Supply</label>
              <select
                value={config.placeOfSupply}
                onChange={(e) => onChange({ ...config, placeOfSupply: e.target.value })}
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 bg-white"
              >
                <option value="">Select state...</option>
                <option value="Outside India (Import)">Outside India (Import / IMPG)</option>
                {GST_STATE_CODES.map((s) => (
                  <option key={s.code} value={s.name}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Import BOE Section */}
          {isImportEffective && (
            <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-amber-950 flex items-center gap-1.5">
                  <Globe className="h-4 w-4 text-amber-600" />
                  Import / Bill of Entry Details (GSTR-2B Section: IMPG)
                </div>
                <span className="rounded-full bg-amber-200/80 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                  100% IGST Enforced (Never CGST/SGST)
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                <div>
                  <label className="block font-semibold text-amber-900 mb-1">BOE No.</label>
                  <input
                    value={config.billOfEntryNo}
                    onChange={(e) => onChange({ ...config, billOfEntryNo: e.target.value })}
                    placeholder="7-digit BOE No."
                    className="w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-amber-900 mb-1">BOE Date</label>
                  <input
                    type="date"
                    value={config.billOfEntryDate}
                    onChange={(e) => onChange({ ...config, billOfEntryDate: e.target.value })}
                    className="w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-amber-900 mb-1">Port Code</label>
                  <input
                    value={config.portCode}
                    onChange={(e) => onChange({ ...config, portCode: e.target.value.toUpperCase() })}
                    placeholder="e.g. INNSA1 / INDEL4"
                    className="w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-amber-900 mb-1">Assessable Value (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={config.assessableValue}
                    onChange={(e) => {
                      const val = e.target.value;
                      onChange({
                        ...config,
                        assessableValue: val,
                        taxableValue: config.taxableValue || val,
                      });
                    }}
                    placeholder="0.00"
                    className="w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-right font-mono font-semibold"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                <div className="flex items-end gap-1.5">
                  <div className="flex-1">
                    <label className="block font-semibold text-amber-900 mb-1">BCD Amount (₹) <span className="font-normal">(Optional)</span></label>
                    <input
                      type="number"
                      step="0.01"
                      value={config.bcdAmount}
                      onChange={(e) => onChange({ ...config, bcdAmount: e.target.value })}
                      placeholder="0.00"
                      className="w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-right font-mono"
                    />
                  </div>
                  <div className="flex-[1.4]">
                    <label className="block font-semibold text-amber-900 mb-1">BCD Ledger</label>
                    <select
                      value={config.bcdLedgerId}
                      onChange={(e) => onChange({ ...config, bcdLedgerId: e.target.value })}
                      className="w-full rounded-lg border border-amber-300 bg-white px-2 py-1.5"
                    >
                      <option value="">(Use Primary / Duty)</option>
                      {dutyLedgers.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <SeeLedgerButton accountId={config.bcdLedgerId} accounts={accounts} onViewLedger={onViewLedger} />
                </div>
                <div className="flex items-end gap-1.5">
                  <div className="flex-1">
                    <label className="block font-semibold text-amber-900 mb-1">SWS Amount (₹) <span className="font-normal">(Optional)</span></label>
                    <input
                      type="number"
                      step="0.01"
                      value={config.swsAmount}
                      onChange={(e) => onChange({ ...config, swsAmount: e.target.value })}
                      placeholder="0.00"
                      className="w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-right font-mono"
                    />
                  </div>
                  <div className="flex-[1.4]">
                    <label className="block font-semibold text-amber-900 mb-1">SWS Ledger</label>
                    <select
                      value={config.swsLedgerId}
                      onChange={(e) => onChange({ ...config, swsLedgerId: e.target.value })}
                      className="w-full rounded-lg border border-amber-300 bg-white px-2 py-1.5"
                    >
                      <option value="">(Use Primary / Duty)</option>
                      {dutyLedgers.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <SeeLedgerButton accountId={config.swsLedgerId} accounts={accounts} onViewLedger={onViewLedger} />
                </div>
              </div>
            </div>
          )}

          {/* Row 3: HSN/SAC, Taxable Value, GST Rate, Cess */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3">
            <div className="lg:col-span-3">
              <label className="block font-semibold text-slate-700 mb-1">HSN / SAC Code</label>
              <input
                value={config.hsnSac}
                onChange={(e) => handleHsnChange(e.target.value)}
                placeholder="e.g. 998314 / 8471"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
              />
              {hsnHint && <div className="text-[10px] text-[#4c3cce] mt-0.5 line-clamp-2">{hsnHint}</div>}
            </div>

            <div className="lg:col-span-3">
              <label className="block font-semibold text-slate-700 mb-1">
                {isImportEffective ? "Taxable / Assessable Base (₹)" : "Taxable Value (₹)"}
              </label>
              <input
                type="number"
                step="0.01"
                value={config.taxableValue}
                onChange={(e) => onChange({ ...config, taxableValue: e.target.value })}
                placeholder="0.00"
                className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 text-right font-mono font-bold text-slate-900"
              />
            </div>

            <div className="lg:col-span-4">
              <label className="block font-semibold text-slate-700 mb-1">GST Rate (%)</label>
              <div className="flex items-center gap-1.5">
                <div className="flex rounded-lg border border-slate-300 bg-white overflow-hidden shrink-0">
                  {RATE_PRESETS.map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => handleRateChange(r)}
                      className={`px-2 py-1.5 text-[11px] font-bold transition ${
                        config.gstRate === r ? "bg-[#4c3cce] text-white" : "text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      {r}%
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="28"
                  value={config.gstRate}
                  onChange={(e) => handleRateChange(e.target.value)}
                  className="w-16 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-right font-mono font-bold"
                />
              </div>
            </div>

            <div className="lg:col-span-2">
              <label className="block font-semibold text-slate-700 mb-1">Cess (₹)</label>
              <input
                type="number"
                step="0.01"
                value={config.cessAmount}
                onChange={(e) => onChange({ ...config, cessAmount: e.target.value })}
                placeholder="0.00"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono"
              />
            </div>
          </div>

          {/* Row 4: Ledgers + See Ledger buttons */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">{spec.primaryLabel}</label>
              <div className="flex items-center gap-1.5">
                <select
                  value={config.primaryLedgerId}
                  onChange={(e) => onChange({ ...config, primaryLedgerId: e.target.value })}
                  className="flex-1 min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-medium"
                >
                  <option value="">Select Ledger...</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.gl_code})
                    </option>
                  ))}
                </select>
                <SeeLedgerButton accountId={config.primaryLedgerId} accounts={accounts} onViewLedger={onViewLedger} />
              </div>
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">{spec.offsetLabel}</label>
              <div className="flex items-center gap-1.5">
                <select
                  value={config.offsetLedgerId}
                  onChange={(e) => onChange({ ...config, offsetLedgerId: e.target.value })}
                  className="flex-1 min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-medium"
                >
                  <option value="">Select Ledger...</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.gl_code})
                    </option>
                  ))}
                </select>
                <SeeLedgerButton accountId={config.offsetLedgerId} accounts={accounts} onViewLedger={onViewLedger} />
              </div>
            </div>

            {spec.id !== "GSTR2B_RECLASS" &&
              (computed.effectiveSupplyMode === "INTRA" ? (
                <>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      CGST Ledger ({spec.isOutput ? "Output" : "Input / Credit"}) — ₹{formatInr(computed.cgstAmount)}
                    </label>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={config.cgstLedgerId}
                        onChange={(e) => onChange({ ...config, cgstLedgerId: e.target.value })}
                        className="flex-1 min-w-0 rounded-lg border border-indigo-200 bg-white px-2.5 py-2 font-medium"
                      >
                        <option value="">Select CGST Ledger...</option>
                        {taxLedgers.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} ({a.gl_code})
                          </option>
                        ))}
                      </select>
                      <SeeLedgerButton accountId={config.cgstLedgerId} accounts={accounts} onViewLedger={onViewLedger} />
                    </div>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      SGST Ledger ({spec.isOutput ? "Output" : "Input / Credit"}) — ₹{formatInr(computed.sgstAmount)}
                    </label>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={config.sgstLedgerId}
                        onChange={(e) => onChange({ ...config, sgstLedgerId: e.target.value })}
                        className="flex-1 min-w-0 rounded-lg border border-indigo-200 bg-white px-2.5 py-2 font-medium"
                      >
                        <option value="">Select SGST Ledger...</option>
                        {taxLedgers.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} ({a.gl_code})
                          </option>
                        ))}
                      </select>
                      <SeeLedgerButton accountId={config.sgstLedgerId} accounts={accounts} onViewLedger={onViewLedger} />
                    </div>
                  </div>
                </>
              ) : (
                <div className={spec.id === "RCM_LIABILITY" ? "" : "md:col-span-2"}>
                  <label className="block font-semibold text-slate-700 mb-1">
                    IGST Ledger ({isImportEffective ? "Import IGST Credit" : spec.isOutput ? "Output" : "Input / Credit"}) — ₹{formatInr(computed.igstAmount)}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <select
                      value={config.igstLedgerId}
                      onChange={(e) => onChange({ ...config, igstLedgerId: e.target.value })}
                      className="flex-1 min-w-0 rounded-lg border border-indigo-200 bg-white px-2.5 py-2 font-medium"
                    >
                      <option value="">Select IGST Ledger...</option>
                      {taxLedgers.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({a.gl_code})
                        </option>
                      ))}
                    </select>
                    <SeeLedgerButton accountId={config.igstLedgerId} accounts={accounts} onViewLedger={onViewLedger} />
                  </div>
                </div>
              ))}

            {spec.id === "RCM_LIABILITY" && (
              <div className="md:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">
                  RCM Output Liability Ledger (Cr GST) — ₹{formatInr(computed.gstAmount)}
                </label>
                <div className="flex items-center gap-1.5">
                  <select
                    value={config.rcmLiabilityLedgerId}
                    onChange={(e) => onChange({ ...config, rcmLiabilityLedgerId: e.target.value })}
                    className="flex-1 min-w-0 rounded-lg border border-rose-200 bg-white px-2.5 py-2 font-medium"
                  >
                    <option value="">Select RCM Liability Ledger...</option>
                    {accounts
                      .filter((a) => a.account_group === "LIABILITY" || a.account_group === "ASSET")
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({a.gl_code})
                        </option>
                      ))}
                  </select>
                  <SeeLedgerButton
                    accountId={config.rcmLiabilityLedgerId}
                    accounts={accounts}
                    onViewLedger={onViewLedger}
                  />
                </div>
              </div>
            )}
          </div>

          {/* Narration */}
          <div>
            <label className="block font-semibold text-slate-600 mb-1">
              Narration <span className="font-normal text-slate-400">(Leave blank for auto GST summary narration)</span>
            </label>
            <input
              value={config.narration}
              onChange={(e) => onChange({ ...config, narration: e.target.value })}
              placeholder={computed.autoNarration || "Enter narration..."}
              className="w-full rounded-lg border border-slate-300 px-3 py-1.5"
            />
          </div>

          {/* Warnings */}
          {computed.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 space-y-1 text-amber-900">
              {computed.warnings.map((w, i) => (
                <div key={i} className="flex items-start gap-1.5 text-[11px]">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600" />
                  <span>{w}</span>
                </div>
              ))}
            </div>
          )}

          {/* Live Dr / Cr Preview */}
          <div className="rounded-xl border border-slate-200 overflow-hidden">
            <div className="bg-slate-50 px-3 py-2 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-slate-800 flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-[#4c3cce]" />
                Live Double-Entry Preview ({computed.gstReturnSection})
              </div>
              <div className="flex items-center gap-3 font-mono text-[11px] font-bold">
                <span>Dr: ₹{formatInr(computed.totalDebit)}</span>
                <span>Cr: ₹{formatInr(computed.totalCredit)}</span>
                <span className={computed.balanced ? "text-emerald-700" : "text-rose-600"}>
                  {computed.balanced ? "Balanced ✓" : "Incomplete"}
                </span>
              </div>
            </div>
            <table className="w-full text-[11px]">
              <thead>
                <tr className="border-b border-slate-100 text-left text-slate-500 bg-white">
                  <th className="py-1.5 px-3 w-12">Side</th>
                  <th className="py-1.5 px-3">Ledger</th>
                  <th className="py-1.5 px-3 w-24">HSN/SAC</th>
                  <th className="py-1.5 px-3 w-16 text-right">Rate</th>
                  <th className="py-1.5 px-3 w-28 text-right">Debit (₹)</th>
                  <th className="py-1.5 px-3 w-28 text-right">Credit (₹)</th>
                  <th className="py-1.5 px-3 w-16 text-center">Ledger</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {computed.lines.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-4 text-center text-slate-400">
                      Enter Taxable / Assessable Value and GST Rate to preview entries.
                    </td>
                  </tr>
                ) : (
                  computed.lines.map((l, idx) => (
                    <tr key={idx} className="bg-white">
                      <td className="py-1.5 px-3 font-bold">
                        <span className={l.side === "Dr" ? "text-indigo-700" : "text-emerald-700"}>{l.side}</span>
                      </td>
                      <td className="py-1.5 px-3 font-medium text-slate-800">{ledgerName(l.accountId)}</td>
                      <td className="py-1.5 px-3 font-mono text-slate-600">{l.hsnCode || "—"}</td>
                      <td className="py-1.5 px-3 font-mono text-right text-slate-600">{l.gstRate}%</td>
                      <td className="py-1.5 px-3 font-mono text-right font-semibold">
                        {l.debit > 0 ? formatInr(l.debit) : "—"}
                      </td>
                      <td className="py-1.5 px-3 font-mono text-right font-semibold">
                        {l.credit > 0 ? formatInr(l.credit) : "—"}
                      </td>
                      <td className="py-1.5 px-3 text-center">
                        <SeeLedgerButton accountId={l.accountId} accounts={accounts} onViewLedger={onViewLedger} />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Footer */}
        <div className="bg-slate-50 border-t border-slate-200 px-5 py-3 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="text-[11px] text-slate-600">
            Taxable: <strong>₹{formatInr(computed.taxableAmount)}</strong>
            {" • "}
            {computed.effectiveSupplyMode === "INTRA" ? (
              <>
                CGST: <strong>₹{formatInr(computed.cgstAmount)}</strong> • SGST: <strong>₹{formatInr(computed.sgstAmount)}</strong>
              </>
            ) : (
              <>
                IGST: <strong>₹{formatInr(computed.igstAmount)}</strong>
              </>
            )}
            {computed.cessAmount > 0 ? <> • Cess: <strong>₹{formatInr(computed.cessAmount)}</strong></> : null}
            {" • "}Total: <strong className="text-[#4c3cce]">₹{formatInr(computed.totalDebit)}</strong>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 font-semibold text-slate-700 hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!computed.balanced}
              onClick={() => onApply(config, computed)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-4 py-2 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-40"
            >
              <CheckCircle2 className="h-4 w-4" />
              {mode === "JOURNAL" ? "Apply to Journal Lines" : "Apply to Payment Entry"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
