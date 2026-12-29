"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, ArrowDownLeft, ArrowUpRight, CheckCircle2, Landmark, Loader2, Search, X } from "lucide-react";
import type { Entity, GlAccount } from "@/db/schema";
import { pickBestTaxLedgerId } from "@/lib/tax-ledger-selector";
import { parseApiFieldErrors } from "@/lib/format-error";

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
  const [billRefNo, setBillRefNo] = useState<string>("");
  const [narration, setNarration] = useState<string>("");
  // Inline GST (e.g. Bank Charges SAC 997159 / GST Expense Payment)
  const [includeGst, setIncludeGst] = useState<boolean>(false);
  const [gstMode, setGstMode] = useState<"INCLUSIVE" | "EXCLUSIVE">("INCLUSIVE");
  const [gstRatePct, setGstRatePct] = useState<number>(18);
  const [gstSupplyType, setGstSupplyType] = useState<"INTRA" | "INTER">("INTRA");
  const [partyGstinInput, setPartyGstinInput] = useState<string>("");
  const [gstInvNoInput, setGstInvNoInput] = useState<string>("");
  const [hsnSacInput, setHsnSacInput] = useState<string>("997159");
  const [isRcmGst, setIsRcmGst] = useState<boolean>(false);
  const [isItcEligible, setIsItcEligible] = useState<boolean>(true);
  const [igstAccOverride, setIgstAccOverride] = useState<string>("");
  const [cgstAccOverride, setCgstAccOverride] = useState<string>("");
  const [sgstAccOverride, setSgstAccOverride] = useState<string>("");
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
  const activeEntityObj = entities.find((e) => e.id === entityId) || null;
  const ownStateCode = (activeEntityObj?.state_code || activeEntityObj?.gstin?.slice(0, 2) || "").trim();

  const fxAmount = Number(amountInput) || 0;
  const fxRate = currencyCode === "INR" ? 1 : Math.max(0.0001, Number(exchangeRateInput) || 1);
  const rawInrAmount = Number((fxAmount * fxRate).toFixed(2));

  const gstActive = includeGst && entryMode !== "CONTRA" && gstRatePct > 0;
  const rawBaseInr = useMemo(() => {
    if (!gstActive) return rawInrAmount;
    if (gstMode === "INCLUSIVE") {
      return Number((rawInrAmount / (1 + gstRatePct / 100)).toFixed(2));
    }
    return rawInrAmount;
  }, [gstActive, gstMode, rawInrAmount, gstRatePct]);
  const gstIgstInr = useMemo(
    () => (gstActive && gstSupplyType === "INTER" ? Number(((rawBaseInr * gstRatePct) / 100).toFixed(2)) : 0),
    [gstActive, gstSupplyType, rawBaseInr, gstRatePct]
  );
  // Equal half split: CGST and SGST MUST ALWAYS be identical under Indian GST law!
  const gstHalfInr = useMemo(() => {
    if (!gstActive || gstSupplyType !== "INTRA") return 0;
    if (gstMode === "INCLUSIVE") {
      return Number((Math.max(0, rawInrAmount - rawBaseInr) / 2).toFixed(2));
    }
    return Number(((rawBaseInr * (gstRatePct / 2)) / 100).toFixed(2));
  }, [gstActive, gstSupplyType, gstMode, rawInrAmount, rawBaseInr, gstRatePct]);
  const gstCgstInr = gstHalfInr;
  const gstSgstInr = gstHalfInr;
  const gstTotalInr = gstActive
    ? gstSupplyType === "INTER"
      ? gstIgstInr
      : Number((gstCgstInr + gstSgstInr).toFixed(2))
    : 0;
  const gstBaseInr =
    gstActive && gstMode === "INCLUSIVE"
      ? Number(Math.max(0, rawInrAmount - gstTotalInr).toFixed(2))
      : rawBaseInr;
  const inrTotal = gstActive
    ? gstMode === "INCLUSIVE"
      ? rawInrAmount
      : Number((gstBaseInr + gstTotalInr).toFixed(2))
    : rawInrAmount;

  const autoIgstId = useMemo(
    () =>
      pickBestTaxLedgerId({
        accounts: entityAccounts,
        isSales: entryMode === "RECEIPT",
        isImport: false,
        isInterState: true,
        head: "IGST",
        rate: gstRatePct,
      }),
    [entityAccounts, entryMode, gstRatePct]
  );
  const autoCgstId = useMemo(
    () =>
      pickBestTaxLedgerId({
        accounts: entityAccounts,
        isSales: entryMode === "RECEIPT",
        isImport: false,
        isInterState: false,
        head: "CGST",
        rate: gstRatePct,
      }),
    [entityAccounts, entryMode, gstRatePct]
  );
  const autoSgstId = useMemo(
    () =>
      pickBestTaxLedgerId({
        accounts: entityAccounts,
        isSales: entryMode === "RECEIPT",
        isImport: false,
        isInterState: false,
        head: "SGST",
        rate: gstRatePct,
      }),
    [entityAccounts, entryMode, gstRatePct]
  );
  const effIgstId = igstAccOverride || autoIgstId;
  const effCgstId = cgstAccOverride || autoCgstId;
  const effSgstId = sgstAccOverride || autoSgstId;
  const taxLedgerChoices = useMemo(
    () =>
      entityAccounts.filter((a) =>
        /(igst|cgst|sgst|utgst|gst|duties|tax)/i.test(`${a.name} ${a.sub_group || ""} ${a.parent_group_name || ""}`)
      ),
    [entityAccounts]
  );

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

  async function submitEntry(keepOpen: boolean, allowDuplicateBillDiffDate = false) {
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
    const cleanPartyGstin = partyGstinInput.trim().toUpperCase();
    const isValidGstin = /^[0-9A-Z]{15}$/.test(cleanPartyGstin);
    if (gstActive && cleanPartyGstin && !isValidGstin) {
      return setErrMsg("Enter a valid 15-character Bank/Party GSTIN (or leave blank).");
    }
    if (gstActive && gstSupplyType === "INTER" && gstIgstInr > 0 && !effIgstId) {
      return setErrMsg("Select an Input/Output IGST ledger for the GST split.");
    }
    if (gstActive && gstSupplyType === "INTRA" && gstCgstInr > 0 && (!effCgstId || !effSgstId)) {
      return setErrMsg("Select Input/Output CGST and SGST ledgers for the GST split.");
    }

    const fxTag = currencyCode !== "INR" ? ` [${currencyCode} ${fxAmount.toFixed(2)} @ ₹${fxRate.toFixed(4)}]` : "";
    const gstTag = gstActive
      ? ` [GST ${gstRatePct}% ${gstMode === "INCLUSIVE" ? "Incl" : "Excl"} · Base ₹${gstBaseInr.toFixed(2)} + Tax ₹${gstTotalInr.toFixed(2)}${hsnSacInput.trim() ? ` · SAC ${hsnSacInput.trim()}` : ""}]`
      : "";
    const finalNarration =
      narration.trim() ||
      `${entryMode === "PAYMENT" ? "Paid to" : entryMode === "RECEIPT" ? "Received from" : "Transferred to"} ${selectedCp.name} via ${paymentMode}${refNo.trim() ? ` (Ref: ${refNo.trim()})` : ""}${gstTag}${fxTag}`;

    const toFx = (inrVal: number) =>
      currencyCode !== "INR" ? Number((inrVal / fxRate).toFixed(4)) : 0;

    const linesPayload: Array<{
      accountId: string;
      debit: number;
      credit: number;
      hsnCode?: string;
      gstRate?: number;
      isRcm?: boolean;
      currencyCode: string;
      exchangeRate: number;
      forexAmount: number;
      description: string;
    }> = [];

    if (gstActive && entryMode === "PAYMENT") {
      linesPayload.push({
        accountId: selectedCp.id,
        debit: gstBaseInr,
        credit: 0,
        hsnCode: hsnSacInput.trim(),
        gstRate: gstRatePct,
        isRcm: isRcmGst,
        currencyCode,
        exchangeRate: fxRate,
        forexAmount: toFx(gstBaseInr),
        description: finalNarration,
      });
      if (gstIgstInr > 0) {
        linesPayload.push({
          accountId: effIgstId,
          debit: gstIgstInr,
          credit: 0,
          hsnCode: hsnSacInput.trim(),
          gstRate: gstRatePct,
          isRcm: isRcmGst,
          currencyCode,
          exchangeRate: fxRate,
          forexAmount: toFx(gstIgstInr),
          description: `GST Credit IGST @${gstRatePct}% — ${selectedCp.name}`,
        });
      }
      if (gstCgstInr > 0) {
        linesPayload.push({
          accountId: effCgstId,
          debit: gstCgstInr,
          credit: 0,
          hsnCode: hsnSacInput.trim(),
          gstRate: gstRatePct / 2,
          isRcm: isRcmGst,
          currencyCode,
          exchangeRate: fxRate,
          forexAmount: toFx(gstCgstInr),
          description: `GST Credit CGST @${gstRatePct / 2}% — ${selectedCp.name}`,
        });
      }
      if (gstSgstInr > 0) {
        linesPayload.push({
          accountId: effSgstId,
          debit: gstSgstInr,
          credit: 0,
          hsnCode: hsnSacInput.trim(),
          gstRate: gstRatePct / 2,
          isRcm: isRcmGst,
          currencyCode,
          exchangeRate: fxRate,
          forexAmount: toFx(gstSgstInr),
          description: `GST Credit SGST @${gstRatePct / 2}% — ${selectedCp.name}`,
        });
      }
      linesPayload.push({
        accountId: selectedBank.id,
        debit: 0,
        credit: inrTotal,
        currencyCode,
        exchangeRate: fxRate,
        forexAmount: toFx(inrTotal),
        description: finalNarration,
      });
    } else if (gstActive && entryMode === "RECEIPT") {
      linesPayload.push({
        accountId: selectedBank.id,
        debit: inrTotal,
        credit: 0,
        currencyCode,
        exchangeRate: fxRate,
        forexAmount: toFx(inrTotal),
        description: finalNarration,
      });
      linesPayload.push({
        accountId: selectedCp.id,
        debit: 0,
        credit: gstBaseInr,
        hsnCode: hsnSacInput.trim(),
        gstRate: gstRatePct,
        currencyCode,
        exchangeRate: fxRate,
        forexAmount: toFx(gstBaseInr),
        description: finalNarration,
      });
      if (gstIgstInr > 0) {
        linesPayload.push({
          accountId: effIgstId,
          debit: 0,
          credit: gstIgstInr,
          hsnCode: hsnSacInput.trim(),
          gstRate: gstRatePct,
          currencyCode,
          exchangeRate: fxRate,
          forexAmount: toFx(gstIgstInr),
          description: `GST Liability IGST @${gstRatePct}% — ${selectedCp.name}`,
        });
      }
      if (gstCgstInr > 0) {
        linesPayload.push({
          accountId: effCgstId,
          debit: 0,
          credit: gstCgstInr,
          hsnCode: hsnSacInput.trim(),
          gstRate: gstRatePct / 2,
          currencyCode,
          exchangeRate: fxRate,
          forexAmount: toFx(gstCgstInr),
          description: `GST Liability CGST @${gstRatePct / 2}% — ${selectedCp.name}`,
        });
      }
      if (gstSgstInr > 0) {
        linesPayload.push({
          accountId: effSgstId,
          debit: 0,
          credit: gstSgstInr,
          hsnCode: hsnSacInput.trim(),
          gstRate: gstRatePct / 2,
          currencyCode,
          exchangeRate: fxRate,
          forexAmount: toFx(gstSgstInr),
          description: `GST Liability SGST @${gstRatePct / 2}% — ${selectedCp.name}`,
        });
      }
    } else {
      linesPayload.push(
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
        }
      );
    }

    const posCode = gstActive && isValidGstin ? cleanPartyGstin.slice(0, 2) : ownStateCode;

    setSaving(true);
    try {
      const res = await fetch("/api/accounting/vouchers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId,
          voucherType: entryMode,
          ...(gstActive && /bank\s*charges?/i.test(selectedCp.name) ? { voucherSubType: "BANK_CHARGES_GST" } : {}),
          status: "POSTED",
          postingDate,
          supplierInvoiceNo: billRefNo.trim() || (gstActive ? (gstInvNoInput.trim() || refNo.trim()) : ""),
          supplierInvoiceDate: billRefNo.trim() || gstActive ? postingDate : "",
          ...(billRefNo.trim() && entryMode !== "CONTRA"
            ? {
                billAllocations: [
                  {
                    accountId: selectedCp.id,
                    partyName: selectedCp.name,
                    billName: billRefNo.trim(),
                    billType: "Agst Ref" as const,
                    billDate: postingDate,
                    amount: inrTotal,
                    drCr: (entryMode === "RECEIPT" ? "CR" : "DR") as "DR" | "CR",
                  },
                ],
              }
            : {}),
          partyName: selectedCp.name,
          partyGstin: gstActive && isValidGstin ? cleanPartyGstin : "",
          placeOfSupply: posCode || "",
          narration: finalNarration,
          taxableAmount: gstActive ? gstBaseInr : inrTotal,
          gstAmount: gstActive ? gstTotalInr : 0,
          igstAmount: gstIgstInr,
          cgstAmount: gstCgstInr,
          sgstAmount: gstSgstInr,
          cessAmount: 0,
          isRcm: gstActive && isRcmGst,
          isEligibleForItc: gstActive ? isItcEligible : true,
          gstReturnSection: gstActive ? (isRcmGst ? "B2B_RCM" : isValidGstin ? "B2B" : "") : "",
          tdsAmount: 0,
          currencyCode,
          exchangeRate: fxRate,
          forexAmount: currencyCode !== "INR" ? toFx(inrTotal) : 0,
          ...(allowDuplicateBillDiffDate ? { allowDuplicateBillDiffDate: true } : {}),
          lines: linesPayload,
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
      if (
        res.status === 409 &&
        json.code === "DUPLICATE_PARTY_BILL_DIFF_DATE" &&
        json.allowOverride === true &&
        !allowDuplicateBillDiffDate
      ) {
        const proceed = window.confirm(
          `${String(json.error || "Already entered!")}\n\nClick OK / Yes to save this entry anyway, or Cancel to review.`
        );
        if (proceed) {
          setSaving(false);
          await submitEntry(keepOpen, true);
          return;
        }
        const parsed = parseApiFieldErrors(json, "Save cancelled due to duplicate bill reference.");
        setErrMsg(`${parsed.message}${parsed.fixHint ? ` | Fix: ${parsed.fixHint}` : ""}`);
        return;
      }
      if (!res.ok) {
        const parsed = parseApiFieldErrors(json, "Failed to save bank entry");
        throw new Error(`${parsed.message}${parsed.fieldList.length ? ` [Fields: ${parsed.fieldList.join(", ")}]` : ""}${parsed.fixHint ? ` | Fix: ${parsed.fixHint}` : ""}`);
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
        setBillRefNo("");
        setGstInvNoInput("");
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

          {/* 5b. Inline GST Option (Bank Charges SAC 997159 / GST Expense Payment for GSTR-2A/2B Recon) */}
          {entryMode !== "CONTRA" && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-2.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 font-bold text-indigo-950 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeGst}
                    onChange={(e) => setIncludeGst(e.target.checked)}
                    className="accent-[#4c3cce]"
                  />
                  Include GST (e.g. Bank Charges + GST / Expense ITC for 2A/2B Recon)
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setIncludeGst(true);
                    setGstMode("INCLUSIVE");
                    setGstRatePct(18);
                    setHsnSacInput("997159");
                    setIsItcEligible(true);
                    const bc = entityAccounts.find((a) => /bank\s*charges?/i.test(a.name) && a.account_group === "EXPENSE");
                    if (bc) setCounterpartyAccountId(bc.id);
                  }}
                  className="rounded-full border border-indigo-300 bg-white hover:bg-indigo-100 px-2.5 py-0.5 text-[10px] font-bold text-[#4c3cce]"
                >
                  ⚡ Bank Charges 18% (SAC 997159)
                </button>
              </div>
              {includeGst && (
                <div className="space-y-2 pt-1 border-t border-indigo-200/70">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div>
                      <label className="block text-[9.5px] font-bold uppercase text-slate-600 mb-0.5">Amount Type</label>
                      <select
                        value={gstMode}
                        onChange={(e) => setGstMode(e.target.value as "INCLUSIVE" | "EXCLUSIVE")}
                        className="w-full rounded border border-indigo-300 bg-white px-2 py-1 text-[11px] font-semibold"
                      >
                        <option value="INCLUSIVE">Inclusive (Matches Bank Debit)</option>
                        <option value="EXCLUSIVE">Exclusive (+ GST Added)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[9.5px] font-bold uppercase text-slate-600 mb-0.5">GST Rate</label>
                      <select
                        value={gstRatePct}
                        onChange={(e) => setGstRatePct(Number(e.target.value))}
                        className="w-full rounded border border-indigo-300 bg-white px-2 py-1 text-[11px] font-mono font-bold"
                      >
                        {[
                          { r: 0, lbl: "0% (Nil)" },
                          { r: 3, lbl: "3% (Gold/Bullion)" },
                          { r: 5, lbl: "5% (GST 2.0 Merit)" },
                          { r: 18, lbl: "18% (GST 2.0 Std)" },
                          { r: 40, lbl: "40% (Rare/Demerit)" },
                          { r: 12, lbl: "12% (Legacy pre-22 Sep 25)" },
                          { r: 28, lbl: "28% (Legacy pre-22 Sep 25)" },
                        ].map((opt) => (
                          <option key={opt.r} value={opt.r}>{opt.lbl}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[9.5px] font-bold uppercase text-slate-600 mb-0.5">Supply Head</label>
                      <select
                        value={gstSupplyType}
                        onChange={(e) => setGstSupplyType(e.target.value as "INTRA" | "INTER")}
                        className="w-full rounded border border-indigo-300 bg-white px-2 py-1 text-[11px] font-semibold"
                      >
                        <option value="INTRA">CGST + SGST (Intra)</option>
                        <option value="INTER">IGST (Inter-State)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[9.5px] font-bold uppercase text-slate-600 mb-0.5">SAC / HSN</label>
                      <input
                        value={hsnSacInput}
                        onChange={(e) => setHsnSacInput(e.target.value.replace(/[^0-9]/g, "").slice(0, 8))}
                        placeholder="997159"
                        className="w-full rounded border border-indigo-300 bg-white px-2 py-1 font-mono text-[11px]"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      value={partyGstinInput}
                      onChange={(e) => {
                        const v = e.target.value.toUpperCase().slice(0, 15);
                        setPartyGstinInput(v);
                        if (/^[0-9]{2}/.test(v) && ownStateCode) {
                          setGstSupplyType(v.slice(0, 2) === ownStateCode ? "INTRA" : "INTER");
                        }
                      }}
                      placeholder="Bank / Vendor GSTIN (for 2A/2B)"
                      className="rounded border border-indigo-300 bg-white px-2 py-1 font-mono text-[11px] uppercase"
                    />
                    <input
                      value={gstInvNoInput}
                      onChange={(e) => setGstInvNoInput(e.target.value)}
                      placeholder="Tax Invoice / Advice No."
                      className="rounded border border-indigo-300 bg-white px-2 py-1 font-mono text-[11px]"
                    />
                    <div className="flex items-center gap-3 text-[10.5px] font-semibold text-slate-700 px-1">
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input type="checkbox" checked={isRcmGst} onChange={(e) => setIsRcmGst(e.target.checked)} className="accent-[#4c3cce]" />
                        RCM
                      </label>
                      <label className="inline-flex items-center gap-1 cursor-pointer">
                        <input type="checkbox" checked={isItcEligible} onChange={(e) => setIsItcEligible(e.target.checked)} className="accent-[#4c3cce]" />
                        ITC Eligible
                      </label>
                    </div>
                  </div>
                  {((gstSupplyType === "INTER" && !effIgstId) || (gstSupplyType === "INTRA" && (!effCgstId || !effSgstId))) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {gstSupplyType === "INTER" ? (
                        <select value={effIgstId} onChange={(e) => setIgstAccOverride(e.target.value)} className="rounded border border-amber-400 bg-amber-50 px-2 py-1 text-[10.5px]">
                          <option value="">Select IGST Ledger...</option>
                          {taxLedgerChoices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                        </select>
                      ) : (
                        <>
                          <select value={effCgstId} onChange={(e) => setCgstAccOverride(e.target.value)} className="rounded border border-amber-400 bg-amber-50 px-2 py-1 text-[10.5px]">
                            <option value="">Select CGST Ledger...</option>
                            {taxLedgerChoices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                          </select>
                          <select value={effSgstId} onChange={(e) => setSgstAccOverride(e.target.value)} className="rounded border border-amber-400 bg-amber-50 px-2 py-1 text-[10.5px]">
                            <option value="">Select SGST Ledger...</option>
                            {taxLedgerChoices.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                          </select>
                        </>
                      )}
                    </div>
                  )}
                  <div className="text-[10.5px] font-mono text-indigo-950 font-semibold">
                    Base: ₹{fmtInr(gstBaseInr)} +{" "}
                    {gstSupplyType === "INTER"
                      ? `IGST: ₹${fmtInr(gstIgstInr)}`
                      : `CGST: ₹${fmtInr(gstCgstInr)} + SGST: ₹${fmtInr(gstSgstInr)}`}{" "}
                    = Total Bank: ₹{fmtInr(inrTotal)}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 6. Mode, Ref/UTR, Optional Bill Ref, Narration */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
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
            {entryMode !== "CONTRA" && (
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Bill / Invoice Ref (Optional)</label>
                <input
                  value={billRefNo}
                  onChange={(e) => setBillRefNo(e.target.value)}
                  placeholder="Agst Ref / Inv No."
                  className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-2 font-mono"
                />
              </div>
            )}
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
              <span className="font-mono font-bold text-indigo-900">
                ₹{fmtInr(gstActive && entryMode === "PAYMENT" ? gstBaseInr : inrTotal)}
              </span>
              {gstActive && entryMode === "PAYMENT" && (
                <span className="ml-1.5 text-indigo-700 font-mono">
                  + GST ₹{fmtInr(gstTotalInr)}
                </span>
              )}
            </div>
            <span className="text-slate-400 font-bold">⇄</span>
            <div>
              <span className="font-bold text-sky-800">Cr</span>{" "}
              <span className="font-semibold text-slate-900">{crAcc?.name || "—"}</span>{" "}
              <span className="font-mono font-bold text-sky-900">
                ₹{fmtInr(gstActive && entryMode === "RECEIPT" ? gstBaseInr : inrTotal)}
              </span>
              {gstActive && entryMode === "RECEIPT" && (
                <span className="ml-1.5 text-sky-700 font-mono">
                  + GST ₹{fmtInr(gstTotalInr)}
                </span>
              )}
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
