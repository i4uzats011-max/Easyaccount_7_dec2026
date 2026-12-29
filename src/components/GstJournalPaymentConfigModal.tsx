"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  Globe,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  UserPlus,
  X,
} from "lucide-react";
import type { GlAccount, PartyProfile } from "@/db/schema";
import { filterTaxLedgersForMode, getDutyEligibleLedgers, pickBestTaxLedgerId } from "@/lib/tax-ledger-selector";
import { lookupHsnByCode } from "@/lib/hsn-catalog";
import { extractPanFromGstin, GST_STATE_CODES, getGstStateName } from "@/lib/gstin-utils";
import { TRADE_COUNTRIES, normalizeCountryOption } from "@/lib/countries";
import { GstSmartInput } from "./GstSmartInput";
import {
  applyPartyToGstConfig,
  computeGstJournalOrPayment,
  detectSupplyModeFromParty,
  findStateCodeByName,
  getNatureSpec,
  getPartyLedgerSlot,
  GST_NATURE_OPTIONS,
  isGstinApplicableForRegType,
  normalizePartyRegType,
  PARTY_GST_REG_OPTIONS,
  type GstBillAllocType,
  type GstComputedEntry,
  type GstEntryConfig,
  type GstEntryMode,
  type GstNature,
  type GstPostingShape,
  type GstSupplyMode,
  type PartyGstRegistrationType,
} from "@/lib/gst-journal-payment";

interface GstJournalPaymentConfigModalProps {
  open: boolean;
  mode: GstEntryMode;
  config: GstEntryConfig;
  accounts: GlAccount[];
  parties?: PartyProfile[];
  tenantId?: string;
  entityId?: string;
  entityName?: string;
  entityGstin?: string | null;
  entityState?: string | null;
  isGstRegistered: boolean;
  onChange: (next: GstEntryConfig) => void;
  onClose: () => void;
  onApply: (config: GstEntryConfig, computed: GstComputedEntry) => void;
  onViewLedger?: (accountId: string, name: string) => void;
  onViewPartyLedger?: (partyName: string, accountId?: string) => void;
  onReloadWorkspace?: () => Promise<void> | void;
}

// GST 2.0 (w.e.f. 22-Sep-2025): primary slabs 0%, 5%, 18%, rare 40%; 12%/28% kept only for legacy pre-reform bills
const RATE_PRESETS = ["0", "5", "18", "40", "12", "28"];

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
  parties = [],
  tenantId,
  entityId,
  entityName,
  entityGstin,
  entityState,
  isGstRegistered,
  onChange,
  onClose,
  onApply,
  onViewLedger,
  onViewPartyLedger,
  onReloadWorkspace,
}: GstJournalPaymentConfigModalProps) {
  const [hsnHint, setHsnHint] = useState<string>("");
  const [partyDropdownOpen, setPartyDropdownOpen] = useState(false);
  const [partyHighlightIdx, setPartyHighlightIdx] = useState(0);
  const [showPartyDetails, setShowPartyDetails] = useState(false);
  const [showOtherDetails, setShowOtherDetails] = useState(false);
  const [gstVerifyBusy, setGstVerifyBusy] = useState(false);
  const [gstVerifyMsg, setGstVerifyMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [createdParties, setCreatedParties] = useState<PartyProfile[]>([]);
  const [createdAccounts, setCreatedAccounts] = useState<GlAccount[]>([]);

  // Inline Quick Create Party state (obeys Rule 3.2: Registration Type first)
  const [showCreateParty, setShowCreateParty] = useState(false);
  const [newPartyBusy, setNewPartyBusy] = useState(false);
  const [newPartyError, setNewPartyError] = useState<string | null>(null);
  const [newPartyType, setNewPartyType] = useState<"VENDOR" | "CUSTOMER" | "BOTH" | "EXPENSE_HEAD" | "LOAN_LENDER" | "LOAN_BORROWER">("VENDOR");
  const [newPartyRegType, setNewPartyRegType] = useState<PartyGstRegistrationType>("Unregistered");
  const [newPartyName, setNewPartyName] = useState("");
  const [newPartyGstin, setNewPartyGstin] = useState("");
  const [newPartyPan, setNewPartyPan] = useState("");
  const [newPartyState, setNewPartyState] = useState("");
  const [newPartyPincode, setNewPartyPincode] = useState("");
  const [newPartyAddress, setNewPartyAddress] = useState("");
  const [newPartyCountry, setNewPartyCountry] = useState("India");
  const [newPartyTerms, setNewPartyTerms] = useState("30");
  const [newPartyPhone, setNewPartyPhone] = useState("");
  const [newPartyEmail, setNewPartyEmail] = useState("");

  useEffect(() => {
    queueMicrotask(() => {
      setCreatedParties([]);
      setCreatedAccounts([]);
      setGstVerifyMsg(null);
      setNewPartyError(null);
      setShowCreateParty(false);
      setHsnHint("");
    });
  }, [entityId, tenantId]);

  const mergedAccounts = useMemo(() => {
    if (createdAccounts.length === 0) return accounts;
    const seen = new Set(accounts.map((a) => a.id));
    return [...accounts, ...createdAccounts.filter((a) => !seen.has(a.id))];
  }, [accounts, createdAccounts]);

  const mergedParties = useMemo(() => {
    if (createdParties.length === 0) return parties;
    const seen = new Set(parties.map((p) => p.id));
    return [...createdParties.filter((p) => !seen.has(p.id)), ...parties];
  }, [parties, createdParties]);

  const natures = GST_NATURE_OPTIONS[mode];
  const spec = getNatureSpec(mode, config.nature);
  const isImportEffective = Boolean(config.isImport || config.supplyMode === "IMPORT" || spec.isImport);
  const partyLedgerSlot = getPartyLedgerSlot(mode, config.nature);
  const regTypeRequiresGstin = isGstinApplicableForRegType(config.gstRegistrationType);

  const filteredParties = useMemo(() => {
    const q = (config.partyName || "").trim().toLowerCase();
    const list = mergedParties.filter((p) => {
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.party_code || "").toLowerCase().includes(q) ||
        (p.gstin || "").toLowerCase().includes(q) ||
        (p.pan || "").toLowerCase().includes(q) ||
        (p.state || "").toLowerCase().includes(q)
      );
    });
    return list.slice(0, 12);
  }, [mergedParties, config.partyName]);

  const taxLedgers = useMemo(
    () =>
      filterTaxLedgersForMode({
        accounts: mergedAccounts,
        isSales: spec.isOutput,
        isImport: isImportEffective,
      }),
    [mergedAccounts, spec.isOutput, isImportEffective]
  );

  const dutyLedgers = useMemo(() => getDutyEligibleLedgers(mergedAccounts), [mergedAccounts]);

  const computed = useMemo(
    () => computeGstJournalOrPayment(config, mergedAccounts, isGstRegistered),
    [config, mergedAccounts, isGstRegistered]
  );

  const selectedPartyObj = useMemo(
    () => mergedParties.find((p) => p.id && p.id === config.partyId) ?? null,
    [mergedParties, config.partyId]
  );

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

  if (!open) return null;

  const autoPickTaxLedgers = (next: GstEntryConfig, nextRateStr = next.gstRate, accList = mergedAccounts): GstEntryConfig => {
    const nextSpec = getNatureSpec(mode, next.nature);
    const nextImport = Boolean(next.isImport || next.supplyMode === "IMPORT" || nextSpec.isImport);
    const rateNum = Number(nextRateStr);
    const validRate = Number.isFinite(rateNum) && rateNum > 0 ? rateNum : 18;
    const isSales = nextSpec.isOutput;
    return {
      ...next,
      cgstLedgerId:
        pickBestTaxLedgerId({
          accounts: accList,
          isSales,
          isImport: false,
          isInterState: false,
          head: "CGST",
          rate: validRate,
        }) || next.cgstLedgerId,
      sgstLedgerId:
        pickBestTaxLedgerId({
          accounts: accList,
          isSales,
          isImport: false,
          isInterState: false,
          head: "SGST",
          rate: validRate,
        }) || next.sgstLedgerId,
      igstLedgerId:
        pickBestTaxLedgerId({
          accounts: accList,
          isSales,
          isImport: nextImport,
          isInterState: true,
          head: "IGST",
          rate: validRate,
        }) || next.igstLedgerId,
    };
  };

  const applyPartySelection = (party: PartyProfile, explicitGlAccount?: GlAccount | null, extraAccounts?: GlAccount[]) => {
    const accList = extraAccounts ?? mergedAccounts;
    const next = applyPartyToGstConfig({
      config,
      party,
      accounts: accList,
      entityGstin,
      entityState,
      explicitLedgerId: explicitGlAccount?.id,
    });
    setPartyDropdownOpen(false);
    setGstVerifyMsg(null);
    onChange(autoPickTaxLedgers(next, next.gstRate, accList));
  };

  const clearSelectedParty = () => {
    setGstVerifyMsg(null);
    onChange({
      ...config,
      partyId: "",
      partyLedgerId: "",
      partyName: "",
      partyGstin: "",
      partyPan: "",
      partyState: "",
      partyAddress: "",
      partyPincode: "",
      partyPhone: "",
      partyEmail: "",
      countryOfResidence: "India",
      gstRegistrationType: isImportEffective ? "Overseas" : "Unregistered",
    });
  };

  const handlePartyRegTypeChange = (nextReg: PartyGstRegistrationType) => {
    setGstVerifyMsg(null);
    const keepGstin = isGstinApplicableForRegType(nextReg);
    const nextCountry =
      nextReg === "Overseas"
        ? config.countryOfResidence && config.countryOfResidence.toLowerCase() !== "india"
          ? config.countryOfResidence
          : "Foreign"
        : "India";
    const det = detectSupplyModeFromParty({
      partyGstin: keepGstin ? config.partyGstin : "",
      partyState: config.partyState,
      countryOfResidence: nextCountry,
      entityGstin,
      entityState,
      isImport: spec.isImport || (nextReg === "Overseas" && !spec.isOutput),
      gstRegistrationType: nextReg,
    });
    const nextSupply: GstSupplyMode =
      spec.isImport || (nextReg === "Overseas" && !spec.isOutput)
        ? "IMPORT"
        : nextReg === "SEZ"
          ? "INTER"
          : det.supplyMode ?? config.supplyMode;
    const next: GstEntryConfig = {
      ...config,
      gstRegistrationType: nextReg,
      partyGstin: keepGstin ? config.partyGstin : "",
      countryOfResidence: nextCountry,
      supplyMode: nextSupply,
      isImport: nextSupply === "IMPORT",
      placeOfSupply:
        nextSupply === "IMPORT"
          ? "Outside India (Import)"
          : det.stateName || (config.placeOfSupply === "Outside India (Import)" ? "" : config.placeOfSupply),
      gstRate: nextReg === "Composition" && !spec.isOutput ? "0" : config.gstRate,
    };
    onChange(autoPickTaxLedgers(next));
  };

  const handlePartyLedgerChange = (ledgerId: string) => {
    onChange({
      ...config,
      partyLedgerId: ledgerId,
      primaryLedgerId: partyLedgerSlot === "primary" && ledgerId ? ledgerId : config.primaryLedgerId,
      offsetLedgerId: partyLedgerSlot === "offset" && ledgerId ? ledgerId : config.offsetLedgerId,
    });
  };

  const handleVerifyGstin = async (verifyMode: "local" | "api", rawGstin: string, target: "config" | "create") => {
    const clean = (rawGstin || "").trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
    if (clean.length !== 15) {
      const msg = "Enter a valid 15-character GSTIN first.";
      if (target === "create") setNewPartyError(msg);
      else setGstVerifyMsg({ ok: false, text: msg });
      return;
    }
    setGstVerifyBusy(true);
    if (target === "create") setNewPartyError(null);
    else setGstVerifyMsg(null);
    try {
      const tenantParam = tenantId ? `&tenantId=${encodeURIComponent(tenantId)}` : "";
      const res = await fetch(`/api/gst/lookup?gstin=${encodeURIComponent(clean)}&mode=${verifyMode}${tenantParam}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.ok === false) {
        const errTxt = String(json.error || "GSTIN lookup failed.");
        if (target === "create") setNewPartyError(errTxt);
        else setGstVerifyMsg({ ok: false, text: errTxt });
        return;
      }
      const trade = String(json.tradeName || json.legalName || "");
      const addr = String(json.address || "");
      const st = String(json.stateName || getGstStateName(clean.slice(0, 2)) || "");
      const pin = String(json.pincode || "").replace(/\D/g, "").slice(0, 6);
      const pan = String(json.pan || extractPanFromGstin(clean) || "").toUpperCase();
      if (target === "create") {
        setNewPartyGstin(clean);
        if (pan) setNewPartyPan(pan);
        if (trade && (verifyMode === "api" || !newPartyName.trim())) setNewPartyName(trade);
        if (st) setNewPartyState(st);
        if (addr) setNewPartyAddress(addr);
        if (pin) setNewPartyPincode(pin);
      } else {
        const det = detectSupplyModeFromParty({
          partyGstin: clean,
          partyState: st,
          countryOfResidence: "India",
          entityGstin,
          entityState,
          isImport: spec.isImport,
          gstRegistrationType: config.gstRegistrationType,
        });
        const next: GstEntryConfig = {
          ...config,
          partyGstin: clean,
          partyName: trade && (verifyMode === "api" || !config.partyName.trim()) ? trade : config.partyName,
          partyPan: pan || config.partyPan,
          partyState: st || config.partyState,
          partyAddress: addr || config.partyAddress,
          partyPincode: pin || config.partyPincode,
          placeOfSupply: isImportEffective ? "Outside India (Import)" : det.stateName || st || config.placeOfSupply,
          supplyMode: isImportEffective ? "IMPORT" : det.supplyMode ?? config.supplyMode,
        };
        onChange(autoPickTaxLedgers(next));
        setGstVerifyMsg({
          ok: true,
          text: `Verified (${verifyMode === "api" ? "Live API" : String(json.source || "Cache/Check")})${trade ? ` — ${trade}` : ""}${st ? ` · ${st}` : ""}`,
        });
      }
    } catch {
      const msg = "GSTIN verification request failed.";
      if (target === "create") setNewPartyError(msg);
      else setGstVerifyMsg({ ok: false, text: msg });
    } finally {
      setGstVerifyBusy(false);
    }
  };

  const openQuickCreateParty = () => {
    setNewPartyError(null);
    setNewPartyType(spec.isOutput ? "CUSTOMER" : "VENDOR");
    setNewPartyRegType(
      isImportEffective
        ? "Overseas"
        : isGstinApplicableForRegType(config.gstRegistrationType)
          ? config.gstRegistrationType
          : "Unregistered"
    );
    setNewPartyName(config.partyName.trim());
    setNewPartyGstin(isGstinApplicableForRegType(config.gstRegistrationType) ? config.partyGstin : "");
    setNewPartyPan(config.partyPan || "");
    setNewPartyState(config.partyState || (config.placeOfSupply !== "Outside India (Import)" ? config.placeOfSupply : ""));
    setNewPartyPincode(config.partyPincode || "");
    setNewPartyAddress(config.partyAddress || "");
    setNewPartyCountry(isImportEffective ? (config.countryOfResidence || "Foreign") : "India");
    setNewPartyTerms(config.paymentTermsDays || "30");
    setNewPartyPhone(config.partyPhone || "");
    setNewPartyEmail(config.partyEmail || "");
    setShowCreateParty(true);
    setPartyDropdownOpen(false);
  };

  const handleQuickCreatePartySubmit = async () => {
    if (!tenantId) {
      setNewPartyError("Company context missing — cannot create party here.");
      return;
    }
    if (newPartyName.trim().length < 2) {
      setNewPartyError("Party name must be at least 2 characters.");
      return;
    }
    setNewPartyBusy(true);
    setNewPartyError(null);
    try {
      const keepGstin = isGstinApplicableForRegType(newPartyRegType);
      const res = await fetch("/api/accounting/parties", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: entityId ?? null,
          partyType: newPartyType,
          name: newPartyName.trim(),
          partyCode: newPartyName.trim(),
          gstRegistrationType: newPartyRegType,
          countryOfResidence: newPartyRegType === "Overseas" ? newPartyCountry.trim() || "Foreign" : "India",
          gstin: keepGstin ? newPartyGstin.trim().toUpperCase() : "",
          pan: newPartyPan.trim().toUpperCase(),
          state: newPartyState.trim(),
          pincode: newPartyPincode.replace(/\D/g, "").slice(0, 6),
          address: newPartyAddress.trim(),
          phone: newPartyPhone.trim(),
          email: newPartyEmail.trim(),
          paymentTermsDays: Math.max(0, Number.parseInt(newPartyTerms || "30", 10) || 30),
          createGlAccount: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNewPartyError(typeof json.error === "string" ? json.error : "Failed to create party.");
        return;
      }
      const savedParty = json.party as PartyProfile;
      const savedGl = (json.glAccount as GlAccount | null | undefined) ?? null;
      const nextAccounts = savedGl && !mergedAccounts.some((a) => a.id === savedGl.id)
        ? [...mergedAccounts, savedGl]
        : mergedAccounts;
      if (savedGl) setCreatedAccounts((prev) => (prev.some((a) => a.id === savedGl.id) ? prev : [...prev, savedGl]));
      setCreatedParties((prev) => (prev.some((p) => p.id === savedParty.id) ? prev : [savedParty, ...prev]));
      setShowCreateParty(false);
      applyPartySelection(savedParty, savedGl, nextAccounts);
      if (onReloadWorkspace) {
        void onReloadWorkspace();
      }
    } catch {
      setNewPartyError("Network error while creating party.");
    } finally {
      setNewPartyBusy(false);
    }
  };

  const handleNatureChange = (natureId: GstNature) => {
    const nextSpec = getNatureSpec(mode, natureId);
    const nextIsSales = nextSpec.isOutput;
    const nextSlot = getPartyLedgerSlot(mode, natureId);
    const primaryFallback = nextIsSales
      ? mergedAccounts.find((a) => a.account_group === "REVENUE")?.id ?? config.primaryLedgerId
      : mergedAccounts.find((a) => a.account_group === "EXPENSE" && !/bank\s*charges|depreciation|round/i.test(a.name))?.id ??
        mergedAccounts.find((a) => a.account_group === "EXPENSE")?.id ??
        config.primaryLedgerId;
    const nextSupply: GstSupplyMode = nextSpec.isImport ? "IMPORT" : nextSpec.defaultSupply;
    const next: GstEntryConfig = {
      ...config,
      nature: natureId,
      supplyMode: nextSupply,
      postingShape: nextSpec.defaultShape,
      isImport: nextSpec.isImport,
      isRcm: nextSpec.isRcm,
      isEligibleForItc: !nextSpec.isOutput && nextSpec.id !== "ITC_REVERSAL",
      hsnSac: natureId === "BANK_CHARGES_PAYMENT" && !config.hsnSac ? "997159" : config.hsnSac,
      placeOfSupply: nextSpec.isImport ? "Outside India (Import)" : config.placeOfSupply === "Outside India (Import)" ? (config.partyState || "") : config.placeOfSupply,
      primaryLedgerId:
        nextSlot === "primary" && config.partyLedgerId
          ? config.partyLedgerId
          : natureId === "BANK_CHARGES_PAYMENT"
            ? mergedAccounts.find((a) => /bank\s*charges/i.test(a.name))?.id ?? primaryFallback
            : nextSpec.isOutput !== spec.isOutput
              ? primaryFallback
              : config.primaryLedgerId,
      offsetLedgerId:
        nextSlot === "offset" && config.partyLedgerId ? config.partyLedgerId : config.offsetLedgerId,
    };
    onChange(autoPickTaxLedgers(next));
  };

  const handleSupplyModeChange = (sm: GstSupplyMode) => {
    const next: GstEntryConfig = {
      ...config,
      supplyMode: sm,
      isImport: sm === "IMPORT",
      placeOfSupply:
        sm === "IMPORT"
          ? "Outside India (Import)"
          : config.placeOfSupply === "Outside India (Import)"
            ? config.partyState || ""
            : config.placeOfSupply,
    };
    onChange(autoPickTaxLedgers(next));
  };

  const handlePlaceOfSupplyChange = (pos: string) => {
    if (pos === "Outside India (Import)") {
      handleSupplyModeChange("IMPORT");
      return;
    }
    const code = findStateCodeByName(pos);
    const entCode = /^\d{2}/.test((entityGstin || "").trim())
      ? (entityGstin || "").trim().slice(0, 2)
      : findStateCodeByName(entityState);
    const nextSupply: GstSupplyMode =
      spec.isImport
        ? "IMPORT"
        : config.gstRegistrationType === "SEZ"
          ? "INTER"
          : code && entCode
            ? code === entCode
              ? "INTRA"
              : "INTER"
            : config.supplyMode;
    const next: GstEntryConfig = {
      ...config,
      placeOfSupply: pos,
      supplyMode: nextSupply,
      isImport: nextSupply === "IMPORT",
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

  const handleGstinChange = (raw: string, meta?: { pan?: string; stateName?: string }) => {
    const clean = raw.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 15);
    const det = detectSupplyModeFromParty({
      partyGstin: clean,
      partyState: meta?.stateName || config.partyState,
      countryOfResidence: config.countryOfResidence,
      entityGstin,
      entityState,
      isImport: isImportEffective,
      gstRegistrationType: config.gstRegistrationType,
    });
    const next: GstEntryConfig = {
      ...config,
      partyGstin: clean,
      partyPan: meta?.pan || det.pan || config.partyPan,
      partyState: !isImportEffective && det.stateName ? det.stateName : config.partyState,
      placeOfSupply: !isImportEffective && det.stateName ? det.stateName : config.placeOfSupply,
      supplyMode: !isImportEffective && det.supplyMode ? det.supplyMode : config.supplyMode,
    };
    onChange(autoPickTaxLedgers(next));
  };

  const handleRateChange = (rateStr: string) => {
    const next = { ...config, gstRate: rateStr };
    onChange(autoPickTaxLedgers(next, rateStr));
  };

  const ledgerName = (id: string) => mergedAccounts.find((a) => a.id === id)?.name || "— Select Ledger —";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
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
            aria-label="Close GST entry config"
            title="Close (Esc)"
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
              <div className="flex rounded-lg border border-slate-300 bg-white overflow-hidden">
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
                    className={`flex-auto whitespace-nowrap py-2 px-2 text-[10px] font-bold transition ${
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

          {/* Row 2: Party Configuration (Master Picker + Reg Type FIRST + Conditional GSTIN + Ledger + Invoice Ref) */}
          <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-3 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
              <div className="flex items-center gap-2 font-bold text-slate-800">
                <Building2 className="h-4 w-4 text-[#4c3cce]" />
                <span>Party &amp; Tax Invoice Configuration</span>
                {selectedPartyObj && (
                  <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                    Linked Master
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {(() => {
                  const linkedLedgerId =
                    config.partyLedgerId ||
                    (partyLedgerSlot === "offset"
                      ? config.offsetLedgerId
                      : partyLedgerSlot === "primary"
                        ? config.primaryLedgerId
                        : "");
                  const partyLabel = config.partyName.trim();
                  const canViewParty = Boolean(onViewPartyLedger && (partyLabel || linkedLedgerId));
                  const canViewGlFallback = Boolean(!canViewParty && onViewLedger && linkedLedgerId);
                  if (!canViewParty && !canViewGlFallback) return null;
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        if (onViewPartyLedger) {
                          const accName = mergedAccounts.find((a) => a.id === linkedLedgerId)?.name || "";
                          onViewPartyLedger(partyLabel || accName, linkedLedgerId || undefined);
                        } else if (onViewLedger && linkedLedgerId) {
                          const acc = mergedAccounts.find((a) => a.id === linkedLedgerId);
                          if (acc) onViewLedger(acc.id, acc.name);
                        }
                      }}
                      title="Open full Party Ledger Statement (Sales / Purchase / Journal / Payment)"
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100"
                    >
                      <Eye className="h-3 w-3" />
                      View Party Ledger
                    </button>
                  );
                })()}
                {config.partyId && (
                  <button
                    type="button"
                    onClick={clearSelectedParty}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-semibold text-slate-600 hover:bg-slate-100"
                  >
                    Clear Party
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowPartyDetails((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  {showPartyDetails ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  Address &amp; PAN
                </button>
                {tenantId && (
                  <button
                    type="button"
                    onClick={() => (showCreateParty ? setShowCreateParty(false) : openQuickCreateParty())}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#4c3cce]/40 bg-indigo-50 px-2.5 py-1 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                  >
                    <UserPlus className="h-3 w-3" />
                    {showCreateParty ? "Close New Party" : "+ Quick Create Party"}
                  </button>
                )}
              </div>
            </div>

            {/* Inline Quick Create Party Form (Rule 3.2: Ask Registration Type FIRST) */}
            {showCreateParty && (
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="font-bold text-[#3f31b8] flex items-center gap-1.5 text-[11px]">
                    <Plus className="h-3.5 w-3.5" />
                    Quick Create Party Master + Auto GL Ledger
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowCreateParty(false)}
                    aria-label="Close create party form"
                    title="Close"
                    className="text-slate-400 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {newPartyError && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-800">
                    {newPartyError}
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">
                      1. Tax / Registration Type *
                    </label>
                    <select
                      value={newPartyRegType}
                      onChange={(e) => {
                        const nextReg = e.target.value as PartyGstRegistrationType;
                        setNewPartyRegType(nextReg);
                        if (!isGstinApplicableForRegType(nextReg)) setNewPartyGstin("");
                        if (nextReg === "Overseas") setNewPartyCountry((prev) => (prev && prev.toLowerCase() !== "india" ? prev : "China"));
                        else setNewPartyCountry("India");
                      }}
                      className="w-full rounded-lg border border-indigo-300 bg-white px-2 py-1.5 text-[11px] font-semibold"
                    >
                      {PARTY_GST_REG_OPTIONS.map((o) => (
                        <option key={o.id} value={o.id}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">Party Role</label>
                    <select
                      value={newPartyType}
                      onChange={(e) => setNewPartyType(e.target.value as typeof newPartyType)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px]"
                    >
                      <option value="VENDOR">Vendor / Supplier (Creditor)</option>
                      <option value="CUSTOMER">Customer (Debtor)</option>
                      <option value="BOTH">Both (Customer &amp; Vendor)</option>
                      <option value="EXPENSE_HEAD">Service / Expense Party</option>
                      <option value="LOAN_LENDER">Loan Lender</option>
                      <option value="LOAN_BORROWER">Loan Borrower</option>
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">Party Name *</label>
                    <input
                      value={newPartyName}
                      onChange={(e) => setNewPartyName(e.target.value)}
                      placeholder="Full legal / trade name"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px]"
                    />
                  </div>
                  {isGstinApplicableForRegType(newPartyRegType) && (
                    <div className="sm:col-span-2">
                      <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">
                        GSTIN (Auto-Prefill Name, PAN, State, Address)
                      </label>
                      <div className="flex items-start gap-1.5">
                        <div className="flex-1 min-w-0">
                          <GstSmartInput
                            value={newPartyGstin}
                            onChange={(val, meta) => {
                              setNewPartyGstin(val);
                              if (meta?.pan) setNewPartyPan(meta.pan);
                              if (meta?.stateName) setNewPartyState(meta.stateName);
                            }}
                            knownParties={mergedParties}
                            placeholder="e.g. 07ABCDE1234F1Z5"
                            className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 font-mono uppercase text-[11px]"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={gstVerifyBusy}
                          onClick={() => handleVerifyGstin("local", newPartyGstin, "create")}
                          className="shrink-0 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          Check
                        </button>
                        <button
                          type="button"
                          disabled={gstVerifyBusy}
                          onClick={() => handleVerifyGstin("api", newPartyGstin, "create")}
                          className="shrink-0 rounded-lg bg-[#4c3cce] px-2 py-1.5 text-[10px] font-semibold text-white hover:bg-[#3f31b8]"
                        >
                          Verify API
                        </button>
                      </div>
                    </div>
                  )}
                  <div>
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">Country</label>
                    <select
                      aria-label="Country"
                      value={TRADE_COUNTRIES.includes(normalizeCountryOption(newPartyCountry)) ? normalizeCountryOption(newPartyCountry) : "__OTHER__"}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === "__OTHER__") {
                          setNewPartyCountry("");
                          setNewPartyRegType("Overseas");
                          setNewPartyGstin("");
                          return;
                        }
                        setNewPartyCountry(v);
                        if (v.toLowerCase() !== "india") {
                          setNewPartyRegType("Overseas");
                          setNewPartyGstin("");
                          if (!newPartyState.trim()) setNewPartyState("Other Country");
                        } else if (newPartyRegType === "Overseas") {
                          setNewPartyRegType("Unregistered");
                          if (newPartyState.trim().toLowerCase() === "other country") setNewPartyState("");
                        }
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px] font-medium"
                    >
                      {TRADE_COUNTRIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                      <option value="__OTHER__">Other (Custom)...</option>
                    </select>
                  </div>
                  {(!TRADE_COUNTRIES.includes(normalizeCountryOption(newPartyCountry)) || newPartyCountry === "") && (
                    <div>
                      <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">Custom Country</label>
                      <input
                        value={newPartyCountry}
                        onChange={(e) => {
                          setNewPartyCountry(e.target.value);
                          if (e.target.value.trim() && e.target.value.trim().toLowerCase() !== "india") {
                            setNewPartyRegType("Overseas");
                            setNewPartyGstin("");
                          }
                        }}
                        placeholder="Type country name"
                        className="w-full rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-[11px]"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">PAN (Optional)</label>
                    <input
                      value={newPartyPan}
                      maxLength={10}
                      onChange={(e) => setNewPartyPan(e.target.value.toUpperCase())}
                      placeholder="ABCDE1234F"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase text-[11px]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">State</label>
                    <select
                      value={newPartyState}
                      onChange={(e) => setNewPartyState(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[11px]"
                    >
                      <option value="">Select state...</option>
                      {GST_STATE_CODES.map((s) => (
                        <option key={s.code} value={s.name}>
                          {s.code} — {s.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">Address</label>
                    <input
                      value={newPartyAddress}
                      onChange={(e) => setNewPartyAddress(e.target.value)}
                      placeholder="Billing address"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">Pincode</label>
                    <input
                      value={newPartyPincode}
                      maxLength={6}
                      onChange={(e) => setNewPartyPincode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                      placeholder="6-digit PIN"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">Credit Terms (Days)</label>
                    <input
                      type="number"
                      min={0}
                      max={3650}
                      value={newPartyTerms}
                      onChange={(e) => setNewPartyTerms(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px]"
                    />
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setShowCreateParty(false)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1 text-[11px] font-semibold text-slate-600"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={newPartyBusy}
                    onClick={handleQuickCreatePartySubmit}
                    className="rounded-lg bg-[#4c3cce] px-3 py-1 text-[11px] font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
                  >
                    {newPartyBusy ? "Creating..." : "Create & Link Party"}
                  </button>
                </div>
              </div>
            )}

            {/* Step 1: Registration Type FIRST + Party Master Search + Conditional GSTIN */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-3">
                <label className="block font-semibold text-slate-700 mb-1">
                  Party Registration Type
                </label>
                <select
                  value={config.gstRegistrationType}
                  onChange={(e) => handlePartyRegTypeChange(e.target.value as PartyGstRegistrationType)}
                  className="w-full rounded-lg border border-indigo-200 bg-indigo-50/40 px-2.5 py-1.5 font-semibold text-slate-800"
                >
                  {PARTY_GST_REG_OPTIONS.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-5 relative">
                <label className="block font-semibold text-slate-700 mb-1">
                  Party / Vendor Name <span className="font-normal text-slate-400">({mergedParties.length} in Master)</span>
                </label>
                <div className="relative">
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    value={config.partyName}
                    onFocus={() => {
                      setPartyDropdownOpen(true);
                      setPartyHighlightIdx(0);
                    }}
                    onBlur={() => setTimeout(() => setPartyDropdownOpen(false), 180)}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPartyDropdownOpen(true);
                      setPartyHighlightIdx(0);
                      onChange({ ...config, partyName: val, partyId: "" });
                    }}
                    onKeyDown={(e) => {
                      if (!partyDropdownOpen || filteredParties.length === 0) return;
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setPartyHighlightIdx((i) => (i + 1) % filteredParties.length);
                      } else if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setPartyHighlightIdx((i) => (i - 1 + filteredParties.length) % filteredParties.length);
                      } else if (e.key === "Enter") {
                        const hit = filteredParties[Math.min(partyHighlightIdx, filteredParties.length - 1)];
                        if (hit) {
                          e.preventDefault();
                          applyPartySelection(hit);
                        }
                      } else if (e.key === "Escape") {
                        setPartyDropdownOpen(false);
                      }
                    }}
                    placeholder="Search Party Master (Name / GSTIN / PAN / State)..."
                    className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-2.5 py-1.5 font-medium"
                  />
                </div>
                {partyDropdownOpen && filteredParties.length > 0 && (
                  <div className="absolute z-40 mt-1 w-full rounded-xl border border-slate-200 bg-white shadow-2xl max-h-56 overflow-y-auto">
                    {filteredParties.slice(0, 80).map((p, idx) => {
                      const pReg = normalizePartyRegType(p.gst_registration_type, p.gstin, p.country_of_residence);
                      const isHi = idx === Math.min(partyHighlightIdx, filteredParties.length - 1);
                      return (
                        <div
                          key={p.id}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            applyPartySelection(p);
                          }}
                          role="option"
                          aria-selected={isHi}
                          className={`w-full px-3 py-2 text-left border-b border-slate-100 last:border-b-0 cursor-pointer flex items-center justify-between gap-2 ${
                            isHi ? "bg-indigo-50" : "hover:bg-slate-50"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-slate-900 truncate">{p.name}</span>
                              <span
                                className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold ${
                                  isGstinApplicableForRegType(pReg)
                                    ? "bg-emerald-100 text-emerald-800"
                                    : pReg === "Overseas"
                                      ? "bg-amber-100 text-amber-900"
                                      : "bg-slate-100 text-slate-600"
                                }`}
                              >
                                {pReg}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[10px] text-slate-500 font-mono">
                              {p.gstin && <span>GSTIN: {p.gstin}</span>}
                              {p.pan && <span>PAN: {p.pan}</span>}
                              {p.state && <span className="font-sans">{p.state}</span>}
                              {p.payment_terms_days > 0 && <span className="font-sans">{p.payment_terms_days}d terms</span>}
                            </div>
                          </div>
                          {onViewPartyLedger && (
                            <button
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                onViewPartyLedger(p.name);
                              }}
                              title={`View Ledger: ${p.name}`}
                              className="shrink-0 inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-1 text-[10px] font-semibold text-emerald-800 hover:bg-emerald-100"
                            >
                              <Eye className="h-3 w-3" />
                              Ledger
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="md:col-span-4">
                {regTypeRequiresGstin ? (
                  <>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Party GSTIN <span className="font-normal text-slate-400">(Auto-Prefill &amp; Verify)</span>
                    </label>
                    <div className="flex items-start gap-1">
                      <div className="flex-1 min-w-0">
                        <GstSmartInput
                          value={config.partyGstin}
                          onChange={(val, meta) => handleGstinChange(val, meta)}
                          knownParties={mergedParties}
                          placeholder="07ABCDE1234F1Z5"
                          className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 font-mono uppercase"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={gstVerifyBusy}
                        onClick={() => handleVerifyGstin("local", config.partyGstin, "config")}
                        title="Check Cache / Checksum (Zero Cost)"
                        className="shrink-0 rounded-lg border border-slate-300 bg-slate-50 px-2 py-1.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        Check
                      </button>
                      <button
                        type="button"
                        disabled={gstVerifyBusy}
                        onClick={() => handleVerifyGstin("api", config.partyGstin, "config")}
                        title="Verify Live via GST API"
                        className="shrink-0 rounded-lg bg-[#4c3cce] px-2 py-1.5 text-[10px] font-semibold text-white hover:bg-[#3f31b8]"
                      >
                        API
                      </button>
                    </div>
                    {gstVerifyMsg && (
                      <div className={`text-[10px] mt-0.5 ${gstVerifyMsg.ok ? "text-emerald-700" : "text-rose-600"}`}>
                        {gstVerifyMsg.text}
                      </div>
                    )}
                    {!gstVerifyMsg && computed.partyPan && (
                      <div className="text-[10px] text-emerald-700 mt-0.5 font-mono">
                        PAN: {computed.partyPan} {computed.detectedStateName ? `• ${computed.detectedStateName}` : ""}
                      </div>
                    )}
                  </>
                ) : config.gstRegistrationType === "Overseas" ? (
                  <>
                    <label className="block font-semibold text-slate-700 mb-1">Country of Origin / Party</label>
                    <input
                      value={config.countryOfResidence}
                      onChange={(e) => onChange({ ...config, countryOfResidence: e.target.value })}
                      placeholder="e.g. China, USA, UAE, Germany"
                      className="w-full rounded-lg border border-amber-300 bg-amber-50/40 px-2.5 py-1.5"
                    />
                    <div className="text-[10px] text-amber-800 mt-0.5">
                      No GSTIN required for Overseas party (Import uses IMPG / 100% IGST).
                    </div>
                  </>
                ) : (
                  <div className="h-full flex flex-col justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[10px] text-slate-500">
                    <span className="font-semibold text-slate-700">{config.gstRegistrationType} Party</span>
                    <span>GSTIN not required — switch Registration Type if party has a GSTIN.</span>
                  </div>
                )}
              </div>
            </div>

            {/* Linked Party Ledger + Invoice / Bill Ref + Place of Supply + Bill-by-Bill */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5">
              <div className="lg:col-span-4">
                <label className="block font-semibold text-slate-600 mb-1">
                  Linked Party GL Ledger{" "}
                  <span className="font-normal text-slate-400">
                    ({partyLedgerSlot === "offset" ? "Auto-syncs Offset" : partyLedgerSlot === "primary" ? "Auto-syncs Primary" : "Reference"})
                  </span>
                </label>
                <div className="flex items-center gap-1.5">
                  <select
                    value={config.partyLedgerId || (partyLedgerSlot === "offset" ? config.offsetLedgerId : partyLedgerSlot === "primary" ? config.primaryLedgerId : "")}
                    onChange={(e) => handlePartyLedgerChange(e.target.value)}
                    className="flex-1 min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                  >
                    <option value="">Select Party Ledger...</option>
                    {mergedAccounts
                      .filter(
                        (a, idx) =>
                          idx < 150 ||
                          a.id === config.partyLedgerId ||
                          a.id === config.offsetLedgerId ||
                          a.id === config.primaryLedgerId
                      )
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({a.gl_code})
                        </option>
                      ))}
                  </select>
                  <SeeLedgerButton
                    accountId={config.partyLedgerId || (partyLedgerSlot === "offset" ? config.offsetLedgerId : partyLedgerSlot === "primary" ? config.primaryLedgerId : "")}
                    accounts={mergedAccounts}
                    onViewLedger={onViewLedger}
                    title="See Party Ledger Statement"
                  />
                </div>
              </div>

              <div className="lg:col-span-3">
                <label className="block font-semibold text-slate-600 mb-1">Tax Invoice / Bill / Ref No.</label>
                <input
                  value={config.referenceNo}
                  onChange={(e) => onChange({ ...config, referenceNo: e.target.value, billRefName: config.billRefName || e.target.value })}
                  placeholder="INV-001 / Bill / CPIN"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>

              <div className="lg:col-span-2">
                <label className="block font-semibold text-slate-600 mb-1">Invoice / Bill Date</label>
                <input
                  type="date"
                  value={config.referenceDate}
                  onChange={(e) => onChange({ ...config, referenceDate: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono"
                />
              </div>

              <div className="lg:col-span-3">
                <label className="block font-semibold text-slate-600 mb-1">Place of Supply</label>
                <select
                  value={config.placeOfSupply}
                  onChange={(e) => handlePlaceOfSupplyChange(e.target.value)}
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

            {/* Bill-by-Bill Reference & Credit Terms + Compact Summary */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end pt-1 border-t border-slate-100">
              <div className="sm:col-span-3">
                <label className="block font-semibold text-slate-600 mb-0.5 text-[10px]">Bill-by-Bill Reference</label>
                <select
                  value={config.billAllocType}
                  onChange={(e) => onChange({ ...config, billAllocType: e.target.value as GstBillAllocType })}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px]"
                >
                  <option value="NONE">No Bill Allocation</option>
                  <option value="New Ref">New Ref (Fresh Bill)</option>
                  <option value="Agst Ref">Agst Ref (Settle Bill)</option>
                  <option value="Advance">Advance</option>
                  <option value="On Account">On Account</option>
                </select>
              </div>
              {config.billAllocType !== "NONE" && (
                <div className="sm:col-span-4">
                  <label className="block font-semibold text-slate-600 mb-0.5 text-[10px]">Bill Ref Name</label>
                  <input
                    value={config.billRefName}
                    onChange={(e) => onChange({ ...config, billRefName: e.target.value })}
                    placeholder={config.referenceNo || "Auto uses Invoice / BOE No."}
                    className="w-full rounded-lg border border-slate-300 px-2 py-1 font-mono text-[11px]"
                  />
                </div>
              )}
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-600 mb-0.5 text-[10px]">Credit Terms (Days)</label>
                <input
                  type="number"
                  min={0}
                  max={3650}
                  value={config.paymentTermsDays}
                  onChange={(e) => onChange({ ...config, paymentTermsDays: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-2 py-1 font-mono text-[11px]"
                />
              </div>
              <div className={`${config.billAllocType !== "NONE" ? "sm:col-span-3" : "sm:col-span-7"} flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500`}>
                <span className="truncate">
                  {config.partyPan || config.partyState || config.partyAddress
                    ? `${config.partyPan ? `PAN: ${config.partyPan}` : ""}${config.partyPan && config.partyState ? " • " : ""}${config.partyState || ""}${config.partyPincode ? ` - ${config.partyPincode}` : ""}`
                    : "Pick a Party Master or expand details."}
                </span>
                <button
                  type="button"
                  onClick={() => setShowOtherDetails((v) => !v)}
                  className={`shrink-0 inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-bold transition ${
                    showOtherDetails
                      ? "border-[#4c3cce] bg-indigo-50 text-[#4c3cce]"
                      : "border-slate-300 bg-white text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
                  }`}
                >
                  {showOtherDetails ? "Hide Other Details ▲" : "Other Details (PO, Veh, Bill) ▼"}
                </button>
              </div>
            </div>

            {showOtherDetails && (
              <div className="space-y-2 rounded-lg border border-indigo-200 bg-indigo-50/40 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-100 pb-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-indigo-900">
                    Optional Party Bill / PO / Vehicle Details
                  </span>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer rounded-full border border-indigo-200 bg-white px-2.5 py-0.5 text-[10px] font-bold text-slate-700">
                    <input
                      type="checkbox"
                      checked={Boolean(config.showOtherDetailsOnPrint)}
                      onChange={(e) => onChange({ ...config, showOtherDetailsOnPrint: e.target.checked })}
                      className="accent-[#4c3cce]"
                    />
                    {config.showOtherDetailsOnPrint ? "Show on Voucher / Bill" : "Internal Only (Hidden on Print)"}
                  </label>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">PO / Purchase Order No. (Optional)</label>
                    <input
                      value={config.poOrderNo || ""}
                      onChange={(e) => onChange({ ...config, poOrderNo: e.target.value })}
                      placeholder="PO / Order Ref No."
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 font-mono text-[11px]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">Effective Date (Optional)</label>
                    <input
                      type="date"
                      value={config.effectiveDate || ""}
                      onChange={(e) => onChange({ ...config, effectiveDate: e.target.value })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 font-mono text-[11px]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">Vehicle No. (Optional)</label>
                    <input
                      value={config.vehicleNo || ""}
                      onChange={(e) => onChange({ ...config, vehicleNo: e.target.value.toUpperCase() })}
                      placeholder="DL01AB1234"
                      className="w-full rounded-lg border border-emerald-300 bg-white px-2 py-1 font-mono uppercase text-[11px]"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">LR / Dispatch No. (Optional)</label>
                    <input
                      value={config.lrNo || ""}
                      onChange={(e) => onChange({ ...config, lrNo: e.target.value })}
                      placeholder="Bilty / LR No."
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 font-mono text-[11px]"
                    />
                  </div>
                  <div className="sm:col-span-2 lg:col-span-4">
                    <label className="block font-semibold text-slate-700 mb-0.5 text-[10px]">Party Bill Details / Other Notes (Optional)</label>
                    <input
                      value={config.partyBillDetails || ""}
                      onChange={(e) => onChange({ ...config, partyBillDetails: e.target.value })}
                      placeholder="Supplier bill ref, challan, site/project note, or internal remarks..."
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px]"
                    />
                  </div>
                </div>
              </div>
            )}

            {showPartyDetails && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <div>
                  <label className="block font-semibold text-slate-600 mb-0.5 text-[10px]">Party PAN</label>
                  <input
                    value={config.partyPan}
                    maxLength={10}
                    onChange={(e) => onChange({ ...config, partyPan: e.target.value.toUpperCase() })}
                    placeholder="ABCDE1234F"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 font-mono uppercase text-[11px]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-0.5 text-[10px]">Party State</label>
                  <select
                    value={config.partyState}
                    onChange={(e) => {
                      const st = e.target.value;
                      const det = detectSupplyModeFromParty({
                        partyGstin: config.partyGstin,
                        partyState: st,
                        countryOfResidence: config.countryOfResidence,
                        entityGstin,
                        entityState,
                        isImport: spec.isImport,
                        gstRegistrationType: config.gstRegistrationType,
                      });
                      const next: GstEntryConfig = {
                        ...config,
                        partyState: st,
                        placeOfSupply: isImportEffective ? "Outside India (Import)" : st || config.placeOfSupply,
                        supplyMode: isImportEffective ? "IMPORT" : det.supplyMode ?? config.supplyMode,
                      };
                      onChange(autoPickTaxLedgers(next));
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  >
                    <option value="">Select state...</option>
                    {GST_STATE_CODES.map((s) => (
                      <option key={s.code} value={s.name}>
                        {s.code} — {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-0.5 text-[10px]">Pincode</label>
                  <input
                    value={config.partyPincode}
                    maxLength={6}
                    onChange={(e) => onChange({ ...config, partyPincode: e.target.value.replace(/\D/g, "").slice(0, 6) })}
                    placeholder="6-digit PIN"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-0.5 text-[10px]">Country</label>
                  <input
                    value={config.countryOfResidence}
                    onChange={(e) => onChange({ ...config, countryOfResidence: e.target.value })}
                    placeholder="India"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-600 mb-0.5 text-[10px]">Billing Address</label>
                  <input
                    value={config.partyAddress}
                    onChange={(e) => onChange({ ...config, partyAddress: e.target.value })}
                    placeholder="Full party billing address"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-0.5 text-[10px]">Phone</label>
                  <input
                    value={config.partyPhone}
                    onChange={(e) => onChange({ ...config, partyPhone: e.target.value })}
                    placeholder="Optional contact no."
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-0.5 text-[10px]">Email</label>
                  <input
                    value={config.partyEmail}
                    onChange={(e) => onChange({ ...config, partyEmail: e.target.value })}
                    placeholder="Optional email"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px]"
                  />
                </div>
              </div>
            )}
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
                  <SeeLedgerButton accountId={config.bcdLedgerId} accounts={mergedAccounts} onViewLedger={onViewLedger} />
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
                  <SeeLedgerButton accountId={config.swsLedgerId} accounts={mergedAccounts} onViewLedger={onViewLedger} />
                </div>
              </div>
            </div>
          )}

          {/* Row 3: HSN/SAC, Transactional Value, GST Taxable Value, GST Rate, Cess */}
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3">
              <div className="lg:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">HSN / SAC</label>
                <input
                  value={config.hsnSac}
                  onChange={(e) => handleHsnChange(e.target.value)}
                  placeholder="e.g. 998314"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                />
                {hsnHint && <div className="text-[10px] text-[#4c3cce] mt-0.5 line-clamp-2">{hsnHint}</div>}
              </div>

              <div className="lg:col-span-3">
                <label className="block font-semibold text-slate-700 mb-1">
                  Transactional Value (₹)
                  <span className="font-normal text-slate-400"> (Ledger Base)</span>
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={config.transactionalValue ?? config.taxableValue}
                  onChange={(e) => {
                    const val = e.target.value;
                    const syncTax = !config.taxableValue || config.taxableValue === (config.transactionalValue ?? "");
                    onChange({
                      ...config,
                      transactionalValue: val,
                      ...(syncTax ? { taxableValue: val } : {}),
                    });
                  }}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono font-bold text-slate-900"
                />
              </div>

              <div className="lg:col-span-3">
                <label className="block font-semibold text-slate-700 mb-1">
                  {isImportEffective ? "Assessable / Taxable (₹)" : "GST Taxable Value (₹)"}
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={config.taxableValue}
                  onChange={(e) => onChange({ ...config, taxableValue: e.target.value })}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 text-right font-mono font-bold text-[#3f31b8]"
                />
              </div>

              <div className="lg:col-span-3">
                <label className="block font-semibold text-slate-700 mb-1">GST Rate (%)</label>
                <div className="flex flex-wrap items-center gap-1">
                  <div className="flex flex-wrap rounded-lg border border-slate-300 bg-white overflow-hidden">
                    {RATE_PRESETS.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => handleRateChange(r)}
                        className={`px-1.5 py-1.5 text-[10px] font-bold transition ${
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
                    max="40"
                    value={config.gstRate}
                    onChange={(e) => handleRateChange(e.target.value)}
                    className="w-14 rounded-lg border border-slate-300 bg-white px-1.5 py-1.5 text-right font-mono font-bold"
                  />
                </div>
              </div>

              <div className="lg:col-span-1">
                <label className="block font-semibold text-slate-700 mb-1">Cess</label>
                <input
                  type="number"
                  step="0.01"
                  value={config.cessAmount}
                  onChange={(e) => onChange({ ...config, cessAmount: e.target.value })}
                  placeholder="0"
                  className="w-full rounded-lg border border-slate-300 bg-white px-1.5 py-1.5 text-right font-mono"
                />
              </div>
            </div>

            {computed.hasValueSplit && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-950">
                <span>
                  <strong>Transactional ₹{formatInr(computed.transactionalAmount)} ≠ GST Taxable ₹{formatInr(computed.taxableAmount)}</strong>
                  {" "}• Non-Taxable Diff: <strong>₹{formatInr(computed.nonTaxableDiff)}</strong> (GST computed strictly on ₹{formatInr(computed.taxableAmount)})
                </span>
                <div className="flex items-center gap-1.5">
                  <label className="text-[10px] font-semibold">Diff Ledger (Optional):</label>
                  <select
                    value={config.nonTaxableDiffLedgerId || ""}
                    onChange={(e) => onChange({ ...config, nonTaxableDiffLedgerId: e.target.value })}
                    className="rounded border border-amber-300 bg-white px-2 py-0.5 text-[10px]"
                  >
                    <option value="">Keep in Primary Ledger</option>
                    {mergedAccounts
                      .filter((a, idx) => idx < 150 || a.id === config.nonTaxableDiffLedgerId)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                </div>
              </div>
            )}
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
                  {mergedAccounts
                    .filter((a, idx) => idx < 150 || a.id === config.primaryLedgerId)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.gl_code})
                      </option>
                    ))}
                </select>
                <SeeLedgerButton accountId={config.primaryLedgerId} accounts={mergedAccounts} onViewLedger={onViewLedger} />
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
                  {mergedAccounts
                    .filter((a, idx) => idx < 150 || a.id === config.offsetLedgerId)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.gl_code})
                      </option>
                    ))}
                </select>
                <SeeLedgerButton accountId={config.offsetLedgerId} accounts={mergedAccounts} onViewLedger={onViewLedger} />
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
                      <SeeLedgerButton accountId={config.cgstLedgerId} accounts={mergedAccounts} onViewLedger={onViewLedger} />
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
                      <SeeLedgerButton accountId={config.sgstLedgerId} accounts={mergedAccounts} onViewLedger={onViewLedger} />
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
                    <SeeLedgerButton accountId={config.igstLedgerId} accounts={mergedAccounts} onViewLedger={onViewLedger} />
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
                    {mergedAccounts
                      .filter((a) => a.account_group === "LIABILITY" || a.account_group === "ASSET")
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({a.gl_code})
                        </option>
                      ))}
                  </select>
                  <SeeLedgerButton
                    accountId={config.rcmLiabilityLedgerId}
                    accounts={mergedAccounts}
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
            <div className="overflow-x-auto">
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
                        <SeeLedgerButton accountId={l.accountId} accounts={mergedAccounts} onViewLedger={onViewLedger} />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            </div>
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
