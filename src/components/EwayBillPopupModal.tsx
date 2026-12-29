"use client";

import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  FileDown,
  MapPin,
  RefreshCw,
  ShieldCheck,
  Truck,
  X,
} from "lucide-react";
import { evaluateVehicleCapacityAndInsurance } from "@/lib/domain-knowledge-model";
import { buildUniversalNicEwayBillJson } from "@/lib/eway-bill-catalog";
import { buildNicBoeEwayBillJson, ICD_PORT_DIRECTORY } from "@/lib/eway-boe-json";
import { downloadNicEwayJsonBlob } from "@/lib/eway-period-json";
import {
  hasRequiredEwayCreds,
  isValidNicTransporterId,
  isValidNicVehicleNo,
  sanitizeNicDocNo,
  sanitizeNicVehicleNo,
  toDmyDateIst,
  validateEwayPreflight,
} from "@/lib/nic-eway-einvoice";
import {
  computeEwayValidityDays,
  indianPincodeToState,
  isValidIndianPincode,
  normalizePincode,
} from "@/lib/pincode-utils";

export interface EwayBillPopupModalProps {
  open: boolean;
  isSales: boolean;
  invoiceNumber: string;
  invoiceDate: string;
  grandTotal: number;
  taxableTotal: number;
  hasSavedVoucher: boolean;
  busy?: boolean;
  distanceBusy?: boolean;
  ewbResult?: string | null;
  errorMessage?: string | null;
  onClearError?: () => void;
  ewayBillNo: string;
  ewayValidUntil?: string;
  onChangeEwayBillNo: (v: string) => void;
  // Part-A: Dispatch From
  dispatchFromName: string;
  onChangeDispatchFromName: (v: string) => void;
  dispatchFromGstin: string;
  onChangeDispatchFromGstin: (v: string) => void;
  dispatchFromAddress: string;
  onChangeDispatchFromAddress: (v: string) => void;
  dispatchFromState: string;
  onChangeDispatchFromState: (v: string) => void;
  fromPincode: string;
  onChangeFromPincode: (v: string) => void;
  // Part-A: Ship To
  shipToName: string;
  onChangeShipToName: (v: string) => void;
  shipToGstin: string;
  onChangeShipToGstin: (v: string) => void;
  shipToAddress: string;
  onChangeShipToAddress: (v: string) => void;
  shipToState: string;
  onChangeShipToState: (v: string) => void;
  toPincode: string;
  onChangeToPincode: (v: string) => void;
  // Part-A Distance
  distanceKm: string;
  onChangeDistanceKm: (v: string) => void;
  pinDistanceMeta: { fromPlace: string; toPlace: string; validityDays: number; source: string } | null;
  onRecalculateDistance: () => void;
  // Part-B: Transport & Vehicle
  transMode: "" | "1" | "2" | "3" | "4";
  onChangeTransMode: (v: "" | "1" | "2" | "3" | "4") => void;
  transporterId: string;
  onChangeTransporterId: (v: string) => void;
  transporterName: string;
  onChangeTransporterName: (v: string) => void;
  vehicleNo: string;
  onChangeVehicleNo: (v: string) => void;
  vehicleType: "R" | "O";
  onChangeVehicleType: (v: "R" | "O") => void;
  lrNo: string;
  onChangeLrNo: (v: string) => void;
  driverMobile?: string;
  onChangeDriverMobile?: (v: string) => void;
  cargoWeightKg: string;
  onChangeCargoWeightKg: (v: string) => void;
  cargoCbm: string;
  onChangeCargoCbm: (v: string) => void;
  vehicleInsExpiry: string;
  onChangeVehicleInsExpiry: (v: string) => void;
  // Actions
  onVerifyGstin: (target: "dispatch" | "ship" | "transporter", gstin: string) => Promise<void>;
  onSavePartAB: () => void;
  onGenerateEway: (opts?: { testMode?: boolean; credsSavedJustNow?: boolean; partAOnly?: boolean }) => void;
  onGenerateEinvoice?: (opts?: { testMode?: boolean; credsSavedJustNow?: boolean; partAOnly?: boolean }) => void;
  irnNo?: string;
  irnAckNo?: string;
  irnAckDate?: string;
  items?: Array<{
    name: string;
    desc?: string;
    hsnCode: string;
    qty: number;
    unit: string;
    taxableAmount: number;
    cgstRate?: number;
    sgstRate?: number;
    igstRate?: number;
    cessRate?: number;
  }>;
  onDownloadNicPdf: () => void;
  onDownloadDetailedPdf: () => void;
  onClose: () => void;
  // Import BOE E-Way JSON Overrides
  isImportBoe?: boolean;
  boeDocNo?: string;
  onChangeBoeDocNo?: (v: string) => void;
  boeDate?: string;
  onChangeBoeDate?: (v: string) => void;
  boePortCode?: string;
  boeFineInr?: number;
  boeTotalIgstInr?: number;
  // Saved API Credentials (auto-reused across future E-Way Bills & E-Invoices)
  savedEwayUsername?: string;
  hasSavedEwayPassword?: boolean;
  hasSavedEwayApiKey?: boolean;
  forceOpenCreds?: boolean;
  onClearForceOpenCreds?: () => void;
  onSaveCredentials?: (creds: {
    ewayUsername: string;
    ewayPassword: string;
    ewayApiKey: string;
    address?: string;
    pincode?: string;
  }) => Promise<boolean>;
}

export function EwayBillPopupModal(props: EwayBillPopupModalProps) {
  const [verifyingTarget, setVerifyingTarget] = useState<"dispatch" | "ship" | "transporter" | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);
  const [showCredsPanel, setShowCredsPanel] = useState(false);
  const [credUserDraft, setCredUserDraft] = useState<string | null>(null);
  const credUser = credUserDraft ?? props.savedEwayUsername ?? "";
  const [credPass, setCredPass] = useState("");
  const [credKey, setCredKey] = useState("");
  const [credSaving, setCredSaving] = useState(false);
  const [credMsg, setCredMsg] = useState<string | null>(null);
  const [useSandboxMode, setUseSandboxMode] = useState(false);
  const [partAOnlyMode, setPartAOnlyMode] = useState(false);
  const [savedLocally, setSavedLocally] = useState<{ user: string; hasPass: boolean; hasKey: boolean } | null>(null);
  const [pendingAction, setPendingAction] = useState<"EWAY" | "IRN">("EWAY");

  const { open: modalOpen, onClose: modalClose } = props;
  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        modalClose();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [modalOpen, modalClose]);

  if (!modalOpen) return null;

  const effectiveSavedUser = savedLocally?.user || props.savedEwayUsername || "";
  const effectiveHasPass = Boolean(savedLocally?.hasPass || props.hasSavedEwayPassword);
  const effectiveHasKey = Boolean(savedLocally?.hasKey || props.hasSavedEwayApiKey);
  const hasRequiredCreds = hasRequiredEwayCreds({
    eway_username: effectiveSavedUser,
    eway_password_enc: effectiveHasPass ? "SAVED" : "",
  });
  const credsOpen = showCredsPanel || Boolean(props.forceOpenCreds);

  async function handleSaveCreds(andRun: boolean) {
    if (!props.onSaveCredentials) return;
    const nextUser = credUser.trim();
    const nextPass = credPass.trim();
    const nextKey = credKey.trim();
    if (!nextUser && !effectiveSavedUser) {
      setCredMsg("Enter your NIC / GSP API User ID first.");
      return;
    }
    if (!nextPass && !effectiveHasPass) {
      setCredMsg("Enter your NIC / GSP API Password — it will be encrypted & saved permanently.");
      return;
    }
    setCredSaving(true);
    setCredMsg(null);
    try {
      const ok = await props.onSaveCredentials({
        ewayUsername: nextUser,
        ewayPassword: nextPass,
        ewayApiKey: nextKey,
        ...(props.isSales && props.dispatchFromAddress.trim() ? { address: props.dispatchFromAddress.trim() } : {}),
        ...(props.isSales && isValidIndianPincode(props.fromPincode) ? { pincode: normalizePincode(props.fromPincode) } : {}),
      });
      if (ok) {
        setSavedLocally({
          user: nextUser || effectiveSavedUser,
          hasPass: true,
          hasKey: Boolean(nextKey || effectiveHasKey),
        });
        setCredMsg("Saved permanently & encrypted! Reused automatically on every future E-Way Bill & E-Invoice ✓");
        setCredPass("");
        setCredKey("");
        setCredUserDraft(null);
        props.onClearForceOpenCreds?.();
        if (andRun) {
          setShowCredsPanel(false);
          if (pendingAction === "IRN" && props.onGenerateEinvoice) {
            props.onGenerateEinvoice({ testMode: useSandboxMode, credsSavedJustNow: true, partAOnly: effectivePartAOnly });
          } else {
            props.onGenerateEway({ testMode: useSandboxMode, credsSavedJustNow: true, partAOnly: effectivePartAOnly });
          }
        }
      } else {
        setCredMsg("Could not save credentials — check posting/admin permissions.");
      }
    } finally {
      setCredSaving(false);
    }
  }

  const cleanVeh = sanitizeNicVehicleNo(props.vehicleNo);
  const cleanDriverMob = (props.driverMobile || "").replace(/\D/g, "").slice(0, 10);
  const driverMobValid = !cleanDriverMob || /^[6-9]\d{9}$/.test(cleanDriverMob);
  const transIdTrim = props.transporterId.trim().toUpperCase();
  const transIdValid = !transIdTrim || isValidNicTransporterId(transIdTrim);
  const isPartAOnlySelected = partAOnlyMode || props.transMode === "";
  const effectivePartAOnly = Boolean(
    isPartAOnlySelected ||
      (transIdTrim && transIdValid && !cleanVeh && (props.transMode === "1" || !props.lrNo.trim()))
  );
  const vehFormatValid = effectivePartAOnly || !cleanVeh || isValidNicVehicleNo(cleanVeh);
  const vehInfo = !effectivePartAOnly && cleanVeh
    ? evaluateVehicleCapacityAndInsurance(
        cleanVeh,
        Number(props.cargoWeightKg || 0),
        Number(props.cargoCbm || 0),
        props.vehicleInsExpiry
      )
    : null;

  const distNum = Number(props.distanceKm || 0);
  const validityDays =
    distNum > 0
      ? computeEwayValidityDays(distNum, props.vehicleType === "O")
      : props.pinDistanceMeta?.validityDays || 1;

  const impPortMeta = props.isImportBoe
    ? ICD_PORT_DIRECTORY[(props.boePortCode || "").trim().toUpperCase()]
    : undefined;
  const effFromPinForCheck = props.fromPincode || (impPortMeta ? String(impPortMeta.pincode) : "");
  const fromStateNum = indianPincodeToState(effFromPinForCheck)?.stateCode ?? impPortMeta?.stateCode ?? 0;
  const toStateNum = indianPincodeToState(props.toPincode)?.stateCode ?? 0;
  const preflightItems =
    props.items && props.items.length > 0
      ? props.items.map((it) => ({ hsnCode: it.hsnCode, taxableAmount: it.taxableAmount, productName: it.name }))
      : [{ hsnCode: "0000", taxableAmount: props.taxableTotal, productName: "Invoice Items" }];
  const preflight = validateEwayPreflight({
    supplyType: props.isSales ? "O" : "I",
    subSupplyType: props.isImportBoe ? "2" : "1",
    docType: props.isImportBoe ? "BOE" : "INV",
    docNo: props.isImportBoe ? props.boeDocNo || "" : props.invoiceNumber,
    docDate: toDmyDateIst(props.isImportBoe ? props.boeDate || props.invoiceDate : props.invoiceDate),
    fromGstin: props.isImportBoe ? "URP" : props.dispatchFromGstin.trim().toUpperCase(),
    fromAddr1: props.dispatchFromAddress || impPortMeta?.addr1 || "",
    fromPlace: props.pinDistanceMeta?.fromPlace || impPortMeta?.place || props.dispatchFromState || props.dispatchFromAddress,
    fromPincode: effFromPinForCheck,
    fromStateCode: props.isImportBoe ? 99 : fromStateNum,
    toGstin: props.shipToGstin.trim().toUpperCase(),
    toAddr1: props.shipToAddress,
    toPlace: props.pinDistanceMeta?.toPlace || props.shipToState || props.shipToAddress,
    toPincode: props.toPincode,
    toStateCode: toStateNum,
    transMode: effectivePartAOnly ? "" : props.transMode,
    partAOnly: effectivePartAOnly,
    transDistance: distNum,
    vehicleNo: effectivePartAOnly ? "" : cleanVeh,
    transporterId: transIdTrim,
    transDocNo: effectivePartAOnly ? "" : props.lrNo,
    items: props.items && props.items.length > 0 ? preflightItems : [{ hsnCode: "9999", taxableAmount: props.taxableTotal }],
  });

  const partAReady =
    isValidIndianPincode(props.fromPincode) &&
    isValidIndianPincode(props.toPincode) &&
    Boolean(props.dispatchFromAddress.trim()) &&
    Boolean(props.shipToAddress.trim());
  const partBReady = effectivePartAOnly
    ? Boolean(transIdTrim && transIdValid)
    : Boolean((transIdTrim && transIdValid) || (cleanVeh && vehFormatValid));

  async function triggerVerify(target: "dispatch" | "ship" | "transporter", gstin: string) {
    setVerifyingTarget(target);
    try {
      await props.onVerifyGstin(target, gstin);
    } finally {
      setVerifyingTarget(null);
    }
  }

  function buildCurrentNicPayload() {
    if (props.isImportBoe) {
      const portCode = (props.boePortCode || "").trim().toUpperCase();
      const portMeta = ICD_PORT_DIRECTORY[portCode];
      const lineItems =
        props.items && props.items.length > 0
          ? props.items
          : [{ name: "IMPORTED GOODS", desc: "IMPORTED GOODS", hsnCode: "", qty: 1, unit: "PCS", taxableAmount: props.taxableTotal, igstRate: 18 }];
      const lineTaxableSum = Number(lineItems.reduce((s, it) => s + Number(it.taxableAmount || 0), 0).toFixed(2));
      const lineIgstSum = Number(
        lineItems.reduce((s, it) => s + Number(((it.taxableAmount * Number(it.igstRate || 0)) / 100).toFixed(2)), 0).toFixed(2)
      );
      return buildNicBoeEwayBillJson({
        draft: {
          sourceFormat: "PDF_CONTAINER_BUNDLE",
          entryMode: "IMPORT_PURCHASE",
          voucherType: "PURCHASE",
          invoiceNo: props.invoiceNumber,
          invoiceDate: props.invoiceDate,
          boeOrShippingBillNo: props.boeDocNo || "",
          boeOrShippingBillDate: props.boeDate || props.invoiceDate,
          postingDate: props.boeDate || props.invoiceDate,
          portCode,
          portPlace: portMeta?.place || "",
          portHeaderAddress: portMeta?.addr1 || "",
          fromPincode: normalizePincode(props.fromPincode) || (portMeta ? String(portMeta.pincode) : ""),
          toPincode: normalizePincode(props.toPincode),
          distanceKm: Math.max(0, Math.round(distNum)),
          partyName: props.dispatchFromName.trim() || "OVERSEAS SUPPLIER",
          partyGstinOrLut: "",
          consigneeName: props.shipToName.trim(),
          consigneeGstin: props.shipToGstin.trim().toUpperCase(),
          consigneeAddress: props.shipToAddress.trim(),
          currencyCode: "INR",
          exchangeRate: 1,
          cbicRate: 1,
          totalForex: lineTaxableSum,
          totalBasicInr: lineTaxableSum,
          totalAssessableInr: lineTaxableSum,
          freightInr: 0,
          insuranceInr: 0,
          bcdInr: 0,
          swsInr: 0,
          caidcOrOtherDutyInr: 0,
          fineInr: Number(props.boeFineInr || 0),
          totalCustomDutyInr: 0,
          totalIgstInr: Number(props.boeTotalIgstInr || 0) > 0 ? Number(props.boeTotalIgstInr) : lineIgstSum,
          igstBreakdownByRate: [],
          warnings: [],
          rawBoeDescriptions: lineItems.map((it) => it.desc || it.name),
          lines: lineItems.map((it) => ({
            itemName: it.name,
            hsnCode: it.hsnCode,
            qty: it.qty || 1,
            unit: it.unit || "PCS",
            altQty: 0,
            altUnit: "",
            rateUnitCode: it.unit || "PCS",
            rateForex: 0,
            rateInr: it.qty > 0 ? Number((it.taxableAmount / it.qty).toFixed(4)) : it.taxableAmount,
            amountForex: 0,
            basicAmountInr: it.taxableAmount,
            assessableValueInr: it.taxableAmount,
            customDutyPct: 0,
            bcdAmountInr: 0,
            swsAmountInr: 0,
            hasExplicitBoeDuties: true,
            gstRate: Number(it.igstRate || 0),
            gstAmountInr: Number(((it.taxableAmount * Number(it.igstRate || 0)) / 100).toFixed(2)),
            godownName: "Main Location",
          })),
        },
        itemNamesAndDescs: lineItems.map((it) => ({
          productName: it.name,
          productDesc: it.desc || it.name,
          hsnCode: it.hsnCode,
          quantity: it.qty || 1,
          qtyUnit: it.unit || "PCS",
          taxableAmount: it.taxableAmount,
          igstRate: Number(it.igstRate || 0),
        })),
        userGstinOverride: props.shipToGstin.trim().toUpperCase(),
        entityNameOverride: props.shipToName.trim(),
        entityAddressOverride: props.shipToAddress.trim(),
        entityPincodeOverride: normalizePincode(props.toPincode),
        fromTrdNameOverride: props.dispatchFromName.trim() || "OVERSEAS SUPPLIER",
        fromAddr1Override: props.dispatchFromAddress.trim() || portMeta?.addr1 || "",
        fromPlaceOverride: props.pinDistanceMeta?.fromPlace || portMeta?.place || props.dispatchFromState.trim(),
        fromPincodeOverride: normalizePincode(props.fromPincode) || (portMeta ? String(portMeta.pincode) : ""),
        transMode: Number(props.transMode) || 1,
        transporterId: transIdTrim,
        transporterName: props.transporterName.trim(),
        transDocNo: effectivePartAOnly ? "" : props.lrNo.trim(),
        vehicleNo: effectivePartAOnly ? "" : cleanVeh,
        vehicleType: props.vehicleType,
        transDistanceKm: Math.max(0, Math.round(distNum)),
      });
    }
    return buildUniversalNicEwayBillJson({
      userGstin: (props.isSales ? props.dispatchFromGstin : props.shipToGstin).trim().toUpperCase() || "URP",
      supplyType: props.isSales ? "O" : "I",
      subSupplyType: 1,
      docType: "INV",
      docNo: sanitizeNicDocNo(props.invoiceNumber) || props.invoiceNumber,
      docDateIso: props.invoiceDate,
      transType: 1,
      fromGstin: props.dispatchFromGstin.trim().toUpperCase() || "URP",
      fromName: props.dispatchFromName.trim() || "Supplier",
      fromAddr1: props.dispatchFromAddress.trim(),
      fromPlace: props.pinDistanceMeta?.fromPlace || props.dispatchFromState.trim(),
      fromPincode: Number(normalizePincode(props.fromPincode) || 0),
      fromStateCode: fromStateNum,
      toGstin: props.shipToGstin.trim().toUpperCase() || "URP",
      toName: props.shipToName.trim() || "Recipient",
      toAddr1: props.shipToAddress.trim(),
      toPlace: props.pinDistanceMeta?.toPlace || props.shipToState.trim(),
      toPincode: Number(normalizePincode(props.toPincode) || 0),
      toStateCode: toStateNum,
      transMode: Number(props.transMode) || 1,
      transDistanceKm: Math.max(0, Math.round(distNum)),
      transporterId: transIdTrim,
      transporterName: props.transporterName.trim(),
      transDocNo: effectivePartAOnly ? "" : props.lrNo.trim(),
      vehicleNo: effectivePartAOnly ? "" : cleanVeh,
      vehicleType: props.vehicleType,
      items:
        props.items && props.items.length > 0
          ? props.items
          : [{ name: "Invoice Supply", hsnCode: "", qty: 1, unit: "PCS", taxableAmount: props.taxableTotal }],
    });
  }

  function handleCopyNicJson() {
    const payload = buildCurrentNicPayload();
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(JSON.stringify(payload, null, 2)).then(
        () => {
          setCopiedJson(true);
          setTimeout(() => setCopiedJson(false), 2000);
        },
        () => {}
      );
    }
  }

  function handleDownloadNicJson() {
    const payload = buildCurrentNicPayload();
    const docSlug = (props.isImportBoe ? props.boeDocNo || props.invoiceNumber : props.invoiceNumber || "eway").replace(/[^A-Za-z0-9_-]/g, "_");
    downloadNicEwayJsonBlob(payload, `EWAY_${props.isImportBoe ? "BOE_" : ""}${docSlug}.json`);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-2 sm:p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-4xl max-h-[92vh] flex flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden min-w-0">
        {/* Header */}
        <div className="px-4 sm:px-5 py-3 bg-gradient-to-r from-amber-500 to-amber-400 text-slate-950 flex flex-wrap items-center justify-between gap-2 shrink-0 min-w-0">
          <div className="flex items-center gap-2.5">
            <div className="rounded-lg bg-slate-950/10 p-1.5">
              <Truck className="h-5 w-5" />
            </div>
            <div>
              <div className="text-sm font-black tracking-tight">
                E-Way Bill Manager — Part-A &amp; Part-B
              </div>
              <div className="text-[11px] font-medium text-slate-900/80">
                {props.isSales ? "Outward Supply" : "Inward Supply"} •{" "}
                {props.isImportBoe
                  ? `BOE #${props.boeDocNo || "Enter BOE No."} • Dt ${toDmyDateIst(props.boeDate || props.invoiceDate)}`
                  : `Inv #${props.invoiceNumber}`}{" "}
                • ₹{props.grandTotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })} • Validity:{" "}
                <strong>{validityDays} day{validityDays === 1 ? "" : "s"}</strong>
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold border ${
                partAReady
                  ? "bg-emerald-900 text-white border-emerald-950"
                  : "bg-white/80 text-amber-950 border-amber-700/40"
              }`}
            >
              Part-A {partAReady ? "Ready ✓" : "Incomplete"}
            </span>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold border ${
                partBReady
                  ? "bg-emerald-900 text-white border-emerald-950"
                  : "bg-white/80 text-amber-950 border-amber-700/40"
              }`}
            >
              {effectivePartAOnly
                ? partBReady
                  ? "Part-A Only (Trans ID) ✓"
                  : "Enter Valid Trans ID"
                : `Part-B ${partBReady ? "Ready ✓" : "Add Vehicle/Trans ID"}`}
            </span>
            <button
              type="button"
              onClick={props.onClose}
              aria-label="Close E-Way Bill popup"
              title="Close (Esc)"
              className="rounded-lg bg-white/80 p-1.5 hover:bg-white text-slate-900"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs">
          {/* Visible Error Alert directly inside the modal so failures are NEVER hidden */}
          {props.errorMessage && (
            <div role="alert" className="rounded-xl border-2 border-rose-400 bg-rose-50 px-3.5 py-2.5 flex items-start justify-between gap-2 text-rose-900">
              <div className="space-y-0.5 min-w-0">
                <div className="font-extrabold text-[11px] uppercase tracking-wide text-rose-800">
                  E-Way Bill Generation Error
                </div>
                <div className="font-semibold break-words">{props.errorMessage}</div>
              </div>
              {props.onClearError && (
                <button
                  type="button"
                  onClick={props.onClearError}
                  className="shrink-0 rounded border border-rose-300 bg-white px-2 py-0.5 text-[10px] font-bold text-rose-800 hover:bg-rose-100"
                >
                  Dismiss
                </button>
              )}
            </div>
          )}
          {/* Status / EWB No Bar */}
          <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-[11px] font-bold text-amber-950">E-Way Bill No. (12-digit):</label>
              <input
                value={props.ewayBillNo}
                onChange={(e) => props.onChangeEwayBillNo(e.target.value.replace(/[^0-9A-Za-z-]/g, "").slice(0, 20))}
                placeholder="Auto after Generate or enter manually"
                className="w-56 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900"
              />
              {props.ewayBillNo && (
                <button
                  type="button"
                  onClick={() => void navigator.clipboard?.writeText(props.ewayBillNo)}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2 py-1 text-[10.5px] font-bold text-amber-900 hover:bg-amber-100"
                  title="Copy E-Way Bill No."
                >
                  <Copy className="h-3 w-3" /> Copy
                </button>
              )}
              {props.ewayValidUntil && (
                <span className="rounded bg-white/80 border border-amber-300 px-2 py-0.5 text-[10px] font-mono font-semibold text-amber-900">
                  Valid: {props.ewayValidUntil}
                </span>
              )}
            </div>
            {props.ewbResult && (
              <div className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800">
                <CheckCircle2 className="h-3.5 w-3.5" /> {props.ewbResult}
              </div>
            )}
            <button
              type="button"
              onClick={() => setShowCredsPanel((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[10.5px] font-bold transition ${
                hasRequiredCreds
                  ? "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                  : "border-rose-300 bg-rose-50 text-rose-900 hover:bg-rose-100"
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              {hasRequiredCreds
                ? `API Saved (${effectiveSavedUser}${effectiveHasKey ? " + Key" : ""} ✓) — Edit`
                : "Set E-Way / IRP API Credentials"}
            </button>
          </div>
          {props.irnNo && (
            <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-[11px] font-mono font-semibold text-emerald-900 flex flex-wrap items-center justify-between gap-2">
              <span className="break-all">
                E-Invoice IRN: {props.irnNo}
                {props.irnAckNo ? ` • Ack: ${props.irnAckNo}` : ""}
                {props.irnAckDate ? ` (${props.irnAckDate})` : ""}
              </span>
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(props.irnNo || "")}
                className="inline-flex items-center gap-1 rounded border border-emerald-400 bg-white px-2 py-0.5 font-sans text-[10px] font-bold text-emerald-800 hover:bg-emerald-100 shrink-0"
              >
                <Copy className="h-3 w-3" /> Copy IRN
              </button>
            </div>
          )}
          {!preflight.ok && !useSandboxMode && (
            <div className="rounded-lg border border-amber-300 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-950 space-y-0.5">
              <div className="font-bold">NIC Pre-Flight Checks (Fix before Live Generation):</div>
              <ul className="list-disc pl-4 space-y-0.5">
                {preflight.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          )}

          {/* API Credentials Drawer (Auto-opens if Generate fails or credentials missing) */}
          {credsOpen && props.onSaveCredentials && (
            <div className="rounded-xl border-2 border-indigo-300 bg-indigo-50/60 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-950">
                    NIC / GSP E-Way Bill API Credentials (Encrypted &amp; Reused Automatically)
                  </div>
                  <div className="text-[10px] text-indigo-800">
                    Save once for this company — future E-Way Bills will automatically reuse these encrypted credentials.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowCredsPanel(false);
                    props.onClearForceOpenCreds?.();
                  }}
                  className="text-[10px] font-bold text-slate-600 hover:underline"
                >
                  Hide
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  value={credUser}
                  onChange={(e) => setCredUserDraft(e.target.value)}
                  placeholder={effectiveSavedUser ? `Current: ${effectiveSavedUser}` : "NIC API User ID / Username *"}
                  className="rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <input
                  type="password"
                  value={credPass}
                  onChange={(e) => setCredPass(e.target.value)}
                  placeholder={effectiveHasPass ? "•••••• (Saved — leave blank to keep)" : "API Password *"}
                  className="rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <input
                  type="password"
                  value={credKey}
                  onChange={(e) => setCredKey(e.target.value)}
                  placeholder={effectiveHasKey ? "•••••• (Key saved)" : "GSP / API Key (Optional)"}
                  className="rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold text-indigo-950 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useSandboxMode}
                    onChange={(e) => setUseSandboxMode(e.target.checked)}
                    className="accent-[#4c3cce]"
                  />
                  Sandbox / Test Mode (uncheck for Live NIC Portal)
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={credSaving}
                    onClick={() => void handleSaveCreds(false)}
                    className="rounded-lg border border-[#4c3cce] bg-white px-3 py-1.5 text-[11px] font-bold text-[#4c3cce] hover:bg-indigo-50 disabled:opacity-50"
                  >
                    {credSaving ? "Saving..." : "Save Permanently"}
                  </button>
                  <button
                    type="button"
                    disabled={credSaving}
                    onClick={() => void handleSaveCreds(true)}
                    className="rounded-lg bg-[#4c3cce] px-3.5 py-1.5 text-[11px] font-bold text-white hover:bg-[#3f31b8] disabled:opacity-50"
                  >
                    Save &amp; Generate Now
                  </button>
                </div>
              </div>
              {credMsg && (
                <div className="text-[11px] font-semibold text-indigo-950">{credMsg}</div>
              )}
            </div>
          )}

          {props.isImportBoe && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 flex flex-wrap items-end gap-3">
              <div className="text-[10.5px] font-extrabold uppercase tracking-wider text-indigo-950 w-full sm:w-auto sm:self-center">
                Document Details (docType: BOE)
              </div>
              <label className="space-y-0.5 flex-1 min-w-[160px]">
                <span className="block text-[10px] font-bold text-indigo-900">
                  Document No. = BOE No. *
                </span>
                <input
                  value={props.boeDocNo || ""}
                  onChange={(e) => props.onChangeBoeDocNo?.(e.target.value)}
                  readOnly={!props.onChangeBoeDocNo}
                  placeholder="Enter Bill of Entry No."
                  className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900"
                />
              </label>
              <label className="space-y-0.5 flex-1 min-w-[150px]">
                <span className="block text-[10px] font-bold text-indigo-900">
                  Document Date = BOE Date *
                </span>
                <input
                  type="date"
                  value={props.boeDate && /^\d{4}-\d{2}-\d{2}$/.test(props.boeDate) ? props.boeDate : ""}
                  onChange={(e) => props.onChangeBoeDate?.(e.target.value)}
                  readOnly={!props.onChangeBoeDate}
                  className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900"
                />
              </label>
              <div className="text-[10px] font-semibold text-indigo-800 pb-1">
                Sent to NIC as: <strong>BOE #{props.boeDocNo || "—"}</strong> dt{" "}
                <strong>{toDmyDateIst(props.boeDate || props.invoiceDate)}</strong>
              </div>
            </div>
          )}

          {/* PART-A: DISPATCH FROM & SHIP TO */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Dispatch From */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-900 flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5 text-[#4c3cce]" /> Part-A · Dispatch From
                </span>
                {props.isImportBoe && (
                  <span className="rounded-full border border-indigo-300 bg-indigo-50 px-2 py-0.5 text-[9.5px] font-bold text-indigo-900">
                    Import BOE · URP (99) → Port State {fromStateNum ? String(fromStateNum).padStart(2, "0") : "—"} (TxType {fromStateNum && toStateNum && fromStateNum !== toStateNum ? "3/4" : "3"})
                  </span>
                )}
              </div>
              <input
                value={props.dispatchFromName}
                onChange={(e) => props.onChangeDispatchFromName(e.target.value)}
                placeholder="Dispatch Legal / Trade Name"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
              />
              <div className="flex gap-1.5">
                <input
                  value={props.dispatchFromGstin}
                  onChange={(e) => props.onChangeDispatchFromGstin(e.target.value.toUpperCase())}
                  placeholder="Dispatch GSTIN (15-char)"
                  maxLength={15}
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs uppercase"
                />
                <button
                  type="button"
                  disabled={verifyingTarget === "dispatch" || props.dispatchFromGstin.trim().length < 15}
                  onClick={() => void triggerVerify("dispatch", props.dispatchFromGstin)}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-[10.5px] font-bold text-[#4c3cce] hover:bg-indigo-100 disabled:opacity-40"
                >
                  <ShieldCheck className="h-3 w-3" />
                  {verifyingTarget === "dispatch" ? "..." : "Verify"}
                </button>
              </div>
              <textarea
                rows={2}
                value={props.dispatchFromAddress}
                onChange={(e) => props.onChangeDispatchFromAddress(e.target.value)}
                placeholder="Complete Dispatch From Street Address, Area, City"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={props.dispatchFromState}
                  onChange={(e) => props.onChangeDispatchFromState(e.target.value)}
                  placeholder="State"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <input
                  value={props.fromPincode}
                  maxLength={6}
                  onChange={(e) => props.onChangeFromPincode(normalizePincode(e.target.value))}
                  placeholder="From PIN (6-digit)"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs font-bold"
                />
              </div>
            </div>

            {/* Ship To */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-900 flex items-center gap-1">
                  <MapPin className="h-3.5 w-3.5 text-emerald-700" /> Part-A · Ship To (Delivery)
                </span>
              </div>
              <input
                value={props.shipToName}
                onChange={(e) => props.onChangeShipToName(e.target.value)}
                placeholder="Ship To / Consignee Name"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
              />
              <div className="flex gap-1.5">
                <input
                  value={props.shipToGstin}
                  onChange={(e) => props.onChangeShipToGstin(e.target.value.toUpperCase())}
                  placeholder="Ship To GSTIN (15-char)"
                  maxLength={15}
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs uppercase"
                />
                <button
                  type="button"
                  disabled={verifyingTarget === "ship" || props.shipToGstin.trim().length < 15}
                  onClick={() => void triggerVerify("ship", props.shipToGstin)}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[10.5px] font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-40"
                >
                  <ShieldCheck className="h-3 w-3" />
                  {verifyingTarget === "ship" ? "..." : "Verify"}
                </button>
              </div>
              <textarea
                rows={2}
                value={props.shipToAddress}
                onChange={(e) => props.onChangeShipToAddress(e.target.value)}
                placeholder="Complete Delivery / Ship To Street Address, Area, City"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={props.shipToState}
                  onChange={(e) => props.onChangeShipToState(e.target.value)}
                  placeholder="State"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
                <input
                  value={props.toPincode}
                  maxLength={6}
                  onChange={(e) => props.onChangeToPincode(normalizePincode(e.target.value))}
                  placeholder="To PIN (6-digit)"
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs font-bold"
                />
              </div>
            </div>
          </div>

          {/* Distance Strip */}
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-bold text-indigo-950">PIN Distance:</span>
              <span className="font-mono">{props.fromPincode || "—"}</span>
              <span>→</span>
              <span className="font-mono">{props.toPincode || "—"}</span>
              <input
                type="number"
                min={0}
                value={props.distanceKm}
                onChange={(e) => props.onChangeDistanceKm(e.target.value)}
                placeholder="KM"
                className="w-24 rounded-lg border border-indigo-300 bg-white px-2 py-1 text-right font-mono font-bold"
              />
              <span className="text-[11px] text-slate-600">km</span>
              {props.pinDistanceMeta && (
                <span className="text-[10.5px] text-indigo-800">
                  ({props.pinDistanceMeta.fromPlace} → {props.pinDistanceMeta.toPlace} • {props.pinDistanceMeta.source})
                </span>
              )}
            </div>
            <button
              type="button"
              disabled={props.distanceBusy}
              onClick={props.onRecalculateDistance}
              className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1 text-[11px] font-bold text-white hover:bg-[#3f31b8] disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${props.distanceBusy ? "animate-spin" : ""}`} />
              Auto-Calculate Distance
            </button>
          </div>

          {/* PART-B: TRANSPORTER & VEHICLE DETAILS */}
          <div className="rounded-xl border border-slate-200 bg-white p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-slate-900 flex items-center gap-1.5">
                <Truck className="h-3.5 w-3.5 text-amber-600" /> Part-B · Transporter &amp; Vehicle Details
              </div>
              <div className="inline-flex rounded-lg border border-slate-300 bg-slate-100 p-0.5 text-[10.5px] font-bold">
                <button
                  type="button"
                  onClick={() => {
                    setPartAOnlyMode(false);
                    if (props.transMode === "") props.onChangeTransMode("1");
                  }}
                  className={`rounded-md px-2.5 py-1 transition ${
                    !partAOnlyMode && props.transMode !== ""
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  With Vehicle No. (Part-A + B)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPartAOnlyMode(true);
                    props.onChangeTransMode("");
                  }}
                  className={`rounded-md px-2.5 py-1 transition ${
                    partAOnlyMode || props.transMode === ""
                      ? "bg-emerald-600 text-white shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Without Vehicle No. (Transporter ID)
                </button>
              </div>
            </div>

            {effectivePartAOnly && (
              <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-950 font-semibold">
                Part-A Only Mode active — <strong>Vehicle No., Transport Mode &amp; LR Doc</strong> are omitted from the NIC API call (prevents Error <code>303: Vehicle number is required</code>). Enter a valid 15-char <strong>Transporter ID / GSTIN</strong> below so the transporter can update Part-B later.
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className={`block text-[10px] font-bold mb-0.5 ${isPartAOnlySelected ? "text-emerald-800" : "text-slate-500"}`}>
                  Transport Mode {isPartAOnlySelected ? "(Not Applicable ✓)" : ""}
                </label>
                <select
                  value={isPartAOnlySelected ? "" : props.transMode}
                  onChange={(e) => {
                    const next = e.target.value as "" | "1" | "2" | "3" | "4";
                    props.onChangeTransMode(next);
                    setPartAOnlyMode(next === "");
                  }}
                  className={`w-full rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                    isPartAOnlySelected
                      ? "border-emerald-400 bg-emerald-50 text-emerald-950"
                      : "border-slate-300 bg-white"
                  }`}
                >
                  <option value="">♦ Not Applicable (Part-A Only — Trans ID)</option>
                  <option value="1">1 — Road</option>
                  <option value="2">2 — Rail</option>
                  <option value="3">3 — Air</option>
                  <option value="4">4 — Ship</option>
                </select>
              </div>
              <div>
                <label className={`block text-[10px] font-bold mb-0.5 ${effectivePartAOnly ? "text-emerald-800" : "text-slate-500"}`}>
                  Transporter ID / GSTIN {effectivePartAOnly ? "(Required *)" : ""}
                </label>
                <div className="flex gap-1">
                  <input
                    value={props.transporterId}
                    onChange={(e) => props.onChangeTransporterId(e.target.value.toUpperCase())}
                    placeholder="15-char GSTIN / TRANSIN"
                    maxLength={15}
                    className={`flex-1 rounded-lg border px-2.5 py-1.5 font-mono text-xs uppercase ${
                      transIdTrim && !transIdValid
                        ? "border-rose-400 bg-rose-50"
                        : effectivePartAOnly && !transIdTrim
                          ? "border-amber-400 bg-amber-50/40"
                          : "border-slate-300 bg-white"
                    }`}
                  />
                  <button
                    type="button"
                    disabled={verifyingTarget === "transporter" || props.transporterId.trim().length < 15}
                    onClick={() => void triggerVerify("transporter", props.transporterId)}
                    className="inline-flex items-center rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-950 hover:bg-amber-100 disabled:opacity-40"
                    title="Verify Transporter GSTIN"
                  >
                    {verifyingTarget === "transporter" ? "..." : "Verify"}
                  </button>
                </div>
                {transIdTrim && !transIdValid && (
                  <div className="text-[10px] text-rose-600 font-semibold mt-0.5">
                    Invalid 15-char GSTIN / TRANSIN format
                  </div>
                )}
              </div>
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Transporter Name</label>
                <input
                  value={props.transporterName}
                  onChange={(e) => props.onChangeTransporterName(e.target.value)}
                  placeholder="e.g. VRL / SafeExpress / Self"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className={`block text-[10px] font-bold mb-0.5 ${effectivePartAOnly ? "text-emerald-700" : "text-slate-500"}`}>
                  {isPartAOnlySelected
                    ? "Vehicle No. (Disabled — Part-A Only)"
                    : transIdTrim && transIdValid
                      ? "Vehicle No. (Optional — Transporter ID entered ✓)"
                      : "Vehicle No. (Optional if Transporter ID given)"}
                </label>
                <input
                  value={props.vehicleNo}
                  disabled={isPartAOnlySelected}
                  onChange={(e) => props.onChangeVehicleNo(e.target.value.toUpperCase())}
                  placeholder={isPartAOnlySelected ? "Omitted — Transporter adds Part-B" : transIdTrim && transIdValid ? "Optional — leave blank for Part-A only" : "e.g. DL01AB1234 (optional w/ Trans ID)"}
                  className={`w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs font-bold uppercase disabled:bg-slate-100 disabled:text-slate-400 ${
                    vehFormatValid ? "border-slate-300 bg-white" : "border-rose-400 bg-rose-50"
                  }`}
                />
                {!vehFormatValid && (
                  <div className="text-[10px] text-rose-600 font-semibold mt-0.5">
                    Expected format: DL01AB1234 (no spaces)
                  </div>
                )}
              </div>
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                  Vehicle Type {effectivePartAOnly ? "(Omitted)" : ""}
                </label>
                <select
                  value={props.vehicleType}
                  disabled={isPartAOnlySelected}
                  onChange={(e) => props.onChangeVehicleType(e.target.value as "R" | "O")}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs disabled:bg-slate-100 disabled:text-slate-400"
                >
                  <option value="R">Regular (200 km / day)</option>
                  <option value="O">Over Dimensional Cargo — ODC (20 km / day)</option>
                </select>
              </div>
              <div>
                <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                  LR / GR / Transport Doc No. {effectivePartAOnly ? "(Omitted for Part-A)" : ""}
                </label>
                <input
                  value={props.lrNo}
                  disabled={isPartAOnlySelected}
                  onChange={(e) => props.onChangeLrNo(e.target.value)}
                  placeholder={isPartAOnlySelected ? "Omitted for Part-A Only" : "LR / Bilty / Airway No."}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-100 disabled:text-slate-400"
                />
              </div>
            </div>

            {props.onChangeDriverMobile && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[10px] font-bold text-slate-700 mb-0.5">
                    Driver Mobile No.
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="tel"
                      value={props.driverMobile || ""}
                      maxLength={10}
                      onChange={(e) =>
                        props.onChangeDriverMobile?.(e.target.value.replace(/\D/g, "").slice(0, 10))
                      }
                      placeholder="10-digit mobile (e.g. 9876543210)"
                      className={`flex-1 rounded-lg border px-2.5 py-1.5 font-mono text-xs font-bold ${
                        driverMobValid ? "border-slate-300 bg-white" : "border-rose-400 bg-rose-50"
                      }`}
                    />
                    {driverMobValid && cleanDriverMob.length === 10 && (
                      <a
                        href={`tel:${cleanDriverMob}`}
                        className="inline-flex items-center rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100"
                        title="Call Driver"
                      >
                        Call
                      </a>
                    )}
                  </div>
                  {!driverMobValid && (
                    <div className="text-[10px] text-rose-600 font-semibold mt-0.5">
                      Enter valid 10-digit Indian mobile number
                    </div>
                  )}
                </div>
                <div className="sm:col-span-2 flex items-end pb-1">
                  <div className="text-[10.5px] text-slate-500">
                    Saved securely with E-Way Bill Part-B, printed on E-Way / Invoice transport copy, and ready for instant driver contact during transit.
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                type="number"
                min={0}
                value={props.cargoWeightKg}
                onChange={(e) => props.onChangeCargoWeightKg(e.target.value)}
                placeholder="Cargo Weight (kg)"
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
              />
              <input
                type="number"
                min={0}
                step="0.1"
                value={props.cargoCbm}
                onChange={(e) => props.onChangeCargoCbm(e.target.value)}
                placeholder="Volume (CBM m³)"
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
              />
              <input
                type="date"
                value={props.vehicleInsExpiry}
                onChange={(e) => props.onChangeVehicleInsExpiry(e.target.value)}
                title="Vehicle Insurance Expiry Date"
                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
              />
            </div>

            {vehInfo && (
              <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] space-y-0.5 text-slate-800">
                <div className="font-bold text-sky-900">
                  {vehInfo.vehicleClass} ({vehInfo.rtoState || vehInfo.vehicleNo})
                </div>
                <div>
                  Rated Capacity: <strong>{vehInfo.estimatedPayloadTons ?? 0} MT</strong> ({vehInfo.estimatedPayloadKg} kg) •{" "}
                  <strong>{vehInfo.estimatedMaxCbm} CBM</strong> • Size: {vehInfo.typicalDimensionsFt}
                </div>
                <div className={vehInfo.insuranceStatus === "EXPIRED" ? "text-rose-700 font-bold" : "text-slate-700"}>
                  Insurance ({vehInfo.insuranceStatus}): {vehInfo.insuranceMessage}
                </div>
                {(vehInfo.multiVehicleSuggested || vehInfo.overVolumeSuggested) && (
                  <div className="text-rose-700 font-bold">{vehInfo.note}</div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        {props.errorMessage && (
          <div className="px-4 py-2 bg-rose-600 text-white text-[11px] font-bold flex items-center justify-between gap-3 shrink-0 min-w-0">
            <span className="break-words min-w-0 flex-1">{props.errorMessage}</span>
            {props.onClearError && (
              <button type="button" onClick={props.onClearError} className="shrink-0 rounded bg-white/20 hover:bg-white/30 px-2.5 py-1 text-[10px]">
                OK
              </button>
            )}
          </div>
        )}
        <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadNicJson}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-400 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-bold text-emerald-900 hover:bg-emerald-100"
              title="Download official NIC E-Way Bill Bulk Upload JSON (v1.0.0621)"
            >
              <FileDown className="h-3.5 w-3.5" /> E-Way JSON
            </button>
            <button
              type="button"
              onClick={handleCopyNicJson}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
            >
              <Copy className="h-3.5 w-3.5" /> {copiedJson ? "Copied JSON ✓" : "Copy NIC JSON"}
            </button>
            <button
              type="button"
              onClick={props.onDownloadNicPdf}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-950 hover:bg-amber-100"
            >
              <FileDown className="h-3.5 w-3.5" /> NIC Portal PDF
            </button>
            <button
              type="button"
              onClick={props.onDownloadDetailedPdf}
              className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-50"
            >
              Detailed EWB PDF
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10.5px] font-semibold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={useSandboxMode}
                onChange={(e) => setUseSandboxMode(e.target.checked)}
                className="accent-[#4c3cce]"
              />
              {useSandboxMode ? "Sandbox Test" : "Live NIC"}
            </label>
            <button
              type="button"
              disabled={props.busy}
              onClick={props.onSavePartAB}
              className="rounded-lg border border-[#4c3cce] bg-indigo-50 px-3 py-1.5 text-xs font-bold text-[#4c3cce] hover:bg-indigo-100 disabled:opacity-50"
            >
              {props.hasSavedVoucher ? "Save Part-A / B" : "Apply to Invoice"}
            </button>
            {props.onGenerateEinvoice && props.isSales && (
              <button
                type="button"
                disabled={props.busy}
                onClick={() => {
                  if (!hasRequiredCreds && !useSandboxMode) {
                    setPendingAction("IRN");
                    setShowCredsPanel(true);
                    setCredMsg("Save your NIC IRP User ID & Password once — reused automatically for every future E-Invoice & E-Way Bill.");
                    return;
                  }
                  props.onGenerateEinvoice?.({ testMode: useSandboxMode, partAOnly: effectivePartAOnly });
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {props.busy ? "Working..." : props.irnNo ? "Re-verify IRN" : "Generate IRN"}
              </button>
            )}
            <button
              type="button"
              disabled={props.busy || !vehFormatValid || !transIdValid || (isPartAOnlySelected && !useSandboxMode && !transIdTrim)}
              onClick={() => {
                if (!hasRequiredCreds && !useSandboxMode) {
                  setPendingAction("EWAY");
                  setShowCredsPanel(true);
                  setCredMsg("Save your E-Way API User ID, Password (and optional API Key) once — we will store them encrypted & reuse them permanently.");
                  return;
                }
                props.onGenerateEway({ testMode: useSandboxMode, partAOnly: effectivePartAOnly });
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-1.5 text-xs font-extrabold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
            >
              <Truck className="h-3.5 w-3.5" />
              {props.busy
                ? "Generating..."
                : props.ewayBillNo
                  ? "Re-verify / Update EWB"
                  : effectivePartAOnly
                    ? "Generate Part-A E-Way Bill"
                    : "Generate E-Way Bill"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
