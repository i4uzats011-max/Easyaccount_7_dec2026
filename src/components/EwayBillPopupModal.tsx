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
import {
  EWAY_CANCEL_REASONS,
  EWAY_EXTEND_REASONS,
  EWAY_SUB_SUPPLY_TYPES,
  EWAY_TRANSIT_TYPES,
  buildUniversalNicEwayBillJson,
} from "@/lib/eway-bill-catalog";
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
  onGenerateEway: (opts?: {
    testMode?: boolean;
    credsSavedJustNow?: boolean;
    partAOnly?: boolean;
    supplyType?: "O" | "I";
    subSupplyType?: string;
    subSupplyDesc?: string;
    docType?: "INV" | "BIL" | "BOE" | "CHL" | "CNT" | "OTH";
  }) => void;
  onGenerateEinvoice?: (opts?: { testMode?: boolean; credsSavedJustNow?: boolean; partAOnly?: boolean }) => void;
  irnNo?: string;
  irnAckNo?: string;
  irnAckDate?: string;
  irnSignedQr?: string;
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
  // Import BOE E-Way JSON Overrides & Live Portal Actions (Official PDF / Details / Extend / Cancel)
  entityId?: string;
  voucherId?: string;
  savedOfficialEwbPdfUrl?: string;
  savedOfficialEwbPdfName?: string;
  onOfficialEwbPdfSaved?: (info: { id: string; url: string; fileName: string }) => void;
  voucherType?: string;
  isImportBoe?: boolean;
  boeDocNo?: string;
  onChangeBoeDocNo?: (v: string) => void;
  boeDate?: string;
  onChangeBoeDate?: (v: string) => void;
  boePortCode?: string;
  onChangeBoePortCode?: (v: string) => void;
  boePortAddress?: string;
  onChangeBoePortAddress?: (v: string) => void;
  boeChallanNo?: string;
  boeBlNo?: string;
  boeFineInr?: number;
  boeTotalIgstInr?: number;
  onEwbMetaUpdated?: (patch: {
    ewayBillNo?: string;
    ewayDate?: string;
    ewayValidUntil?: string;
    ewayQrPayload?: string;
    cancelled?: boolean;
    cancelDate?: string;
    irnNo?: string;
    irnAckNo?: string;
    irnAckDate?: string;
    irnSignedQr?: string;
    irnStatus?: string;
  }) => void;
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
  const [transCacheNote, setTransCacheNote] = useState<string>("");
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
  const [activeEwbTab, setActiveEwbTab] = useState<"generate" | "official" | "extend" | "cancel">("generate");
  const [docPresetOverride, setDocPresetOverride] = useState<"AUTO" | "INV" | "BOE" | "CNT" | "DBN" | "CHL" | "BIL" | "OTH">("AUTO");
  const [supplyOverride, setSupplyOverride] = useState<"AUTO" | "O" | "I">("AUTO");
  const [subSupplyOverride, setSubSupplyOverride] = useState<string>("");
  const [subSupplyDescOverride, setSubSupplyDescOverride] = useState<string>("");
  // Live NIC Actions state (Official PDF / Details / Extend / Cancel)
  const [portalBusy, setPortalBusy] = useState(false);
  const [portalMsg, setPortalMsg] = useState<string | null>(null);
  const [portalErr, setPortalErr] = useState<string | null>(null);
  const [liveDetails, setLiveDetails] = useState<Record<string, unknown> | null>(null);
  // Extend Validity fields
  const [extRemDist, setExtRemDist] = useState("");
  const [extFromPlace, setExtFromPlace] = useState("");
  const [extFromPin, setExtFromPin] = useState("");
  const [extStatus, setExtStatus] = useState<"M" | "T">("M");
  const [extTransitType, setExtTransitType] = useState<"R" | "W" | "O">("R");
  const [extAddressLine1, setExtAddressLine1] = useState("");
  const [extReasonCode, setExtReasonCode] = useState<number>(4);
  const [extRemark, setExtRemark] = useState("");
  const [extVehicleNo, setExtVehicleNo] = useState("");
  // Part-B vehicle update fields
  const [updVehNo, setUpdVehNo] = useState("");
  const [updVehFromPlace, setUpdVehFromPlace] = useState("");
  const [updVehReasonCode, setUpdVehReasonCode] = useState("1");
  const [updVehRemark, setUpdVehRemark] = useState("");
  // Cancel fields
  const [cancelReasonCode, setCancelReasonCode] = useState<string>("3");
  const [cancelRemark, setCancelRemark] = useState("");
  const [cancelConfirmChecked, setCancelConfirmChecked] = useState(false);
  const [savedLocally, setSavedLocally] = useState<{ user: string; hasPass: boolean; hasKey: boolean } | null>(null);
  const [pendingAction, setPendingAction] = useState<"EWAY" | "IRN">("EWAY");

  const { open: modalOpen, onClose: modalClose } = props;
  const transIdTrim = props.transporterId.trim().toUpperCase();
  const transIdValid = !transIdTrim || isValidNicTransporterId(transIdTrim);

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

  // Persistent DB Profile Cache: typing a previously verified 15-char Transporter ID / GSTIN auto-fills name across all tenants at ₹0 API cost
  // MUST live above early `if (!modalOpen) return null;` to avoid React error #310!
  useEffect(() => {
    if (!modalOpen || transIdTrim.length !== 15 || !transIdValid) {
      return;
    }
    let cancelled = false;
    fetch(`/api/gst/lookup?gstin=${encodeURIComponent(transIdTrim)}&mode=local`)
      .then((r) => r.json().catch(() => null))
      .then((json) => {
        if (cancelled || !json) return;
        const src = String(json.source || "").toUpperCase();
        const nm = String(json.tradeName || json.legalName || "").trim();
        if (src.includes("CACHE") && nm) {
          if (!props.transporterName.trim()) {
            props.onChangeTransporterName(nm);
          }
          setTransCacheNote(`Cached Profile: ${nm}`);
        } else {
          setTransCacheNote("");
        }
      })
      .catch(() => {
        if (!cancelled) setTransCacheNote("");
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modalOpen, transIdTrim, transIdValid]);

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
  // Resolve effective Supply / Sub-Supply / Doc Type (auto-supports BOE, Credit Note CNT, Debit Note OTH+8!)
  const vtUpper = String(props.voucherType || "").toUpperCase();
  const autoDocPreset: "INV" | "BOE" | "CNT" | "DBN" | "CHL" | "BIL" | "OTH" = props.isImportBoe
    ? "BOE"
    : vtUpper === "CREDIT_NOTE"
      ? "CNT"
      : vtUpper === "DEBIT_NOTE"
        ? "DBN"
        : "INV";
  const activePreset = docPresetOverride === "AUTO" ? autoDocPreset : docPresetOverride;
  const effDocType: "INV" | "BIL" | "BOE" | "CHL" | "CNT" | "OTH" =
    activePreset === "DBN" ? "OTH" : activePreset;
  const effSupplyType: "O" | "I" =
    supplyOverride !== "AUTO"
      ? supplyOverride
      : activePreset === "BOE"
        ? "I"
        : activePreset === "CNT"
          ? "I"
          : activePreset === "DBN"
            ? "O"
            : props.isSales
              ? "O"
              : "I";
  const effSubSupplyType: string =
    subSupplyOverride ||
    (activePreset === "BOE"
      ? "2"
      : activePreset === "CNT"
        ? "7"
        : activePreset === "DBN"
          ? "8"
          : "1");
  const effSubSupplyDesc: string =
    subSupplyDescOverride ||
    (activePreset === "DBN" ? "Debit Note / Return" : effSubSupplyType === "8" ? "Others" : "");
  const effectiveIsImportBoe = Boolean(props.isImportBoe || activePreset === "BOE");

  async function callPortalAction(action: string, extra: Record<string, unknown>) {
    setPortalBusy(true);
    setPortalErr(null);
    setPortalMsg(null);
    try {
      const res = await fetch("/api/gst/gsp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          entityId: props.entityId,
          gstin: (props.isSales ? props.dispatchFromGstin : props.shipToGstin).trim().toUpperCase(),
          testMode: useSandboxMode,
          ...extra,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (json.needsCredentials) setShowCredsPanel(true);
        throw new Error(String(json.error || `Portal request failed (HTTP ${res.status})`));
      }
      return json as Record<string, unknown>;
    } catch (err) {
      setPortalErr(err instanceof Error ? err.message : "Portal request failed");
      return null;
    } finally {
      setPortalBusy(false);
    }
  }

  async function handleDownloadOfficialNicPdf(printType: "regular" | "detailed") {
    const cleanEwb = props.ewayBillNo.replace(/\s+/g, "").trim();
    if (!/^\d{12}$/.test(cleanEwb) && !useSandboxMode) {
      setPortalErr("Enter a valid 12-digit E-Way Bill No. first (or enable Sandbox Test).");
      return;
    }
    const json = await callPortalAction("ewaybill_pdf", {
      ewaybillNo: cleanEwb || "351000000123",
      printType,
      ...(props.voucherId ? { voucherId: props.voucherId } : {}),
    });
    if (!json) return;
    const savedUrl = String(json.savedFileUrl || "").trim();
    const savedId = String(json.savedAttachmentId || "").trim();
    const savedName = String(json.savedFileName || "").trim();
    if (savedUrl && savedId) {
      props.onOfficialEwbPdfSaved?.({ id: savedId, url: savedUrl, fileName: savedName || `Official_NIC_EWB_${cleanEwb}_${printType}.pdf` });
    }
    const b64 = String(json.pdfBase64 || "").trim();
    if (!b64) {
      setPortalErr("Portal did not return PDF bytes. Verify credentials & E-Way Bill No.");
      return;
    }
    try {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: String(json.contentType || "application/pdf") });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Official_EWB_${cleanEwb || "TEST"}_${printType}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      setPortalMsg(
        savedUrl
          ? `Downloaded & saved original NIC E-Way Bill PDF in database (${savedName || printType}) ✓`
          : `Downloaded Official NIC E-Way Bill PDF (${printType}) ✓`
      );
    } catch {
      setPortalErr("Could not decode PDF bytes from portal response.");
    }
  }

  async function handleFetchLiveDetails(mode: "details" | "lookup") {
    const cleanEwb = props.ewayBillNo.replace(/\s+/g, "").trim();
    const json =
      mode === "details"
        ? await callPortalAction("ewaybill_details", { ewaybillNo: cleanEwb || (useSandboxMode ? "351000000123" : "") })
        : await callPortalAction("ewaybill_lookup", {
            docType: effDocType,
            docNo: sanitizeNicDocNo(effectiveIsImportBoe ? props.boeDocNo || "" : props.invoiceNumber),
            docDate: toDmyDateIst(effectiveIsImportBoe ? props.boeDate || props.invoiceDate : props.invoiceDate),
          });
    if (!json) return;
    const raw = (json.gspResponse && typeof json.gspResponse === "object"
      ? (json.gspResponse as Record<string, unknown>).data || json.gspResponse
      : json) as Record<string, unknown>;
    setLiveDetails(raw);
    const foundNo = String(json.ewayBillNo || raw.ewaybill_no || raw.ewbNo || "").trim();
    const foundDt = String(json.ewayDate || raw.ewaybill_date || raw.ewbDate || "").trim();
    const foundValid = String(json.ewayValidUntil || raw.valid_upto || raw.validUpto || "").trim();
    const foundQr = String(json.ewayQrPayload || raw.eway_qr_payload || raw.qrCode || "").trim();
    if (foundNo) {
      props.onChangeEwayBillNo(foundNo);
      props.onEwbMetaUpdated?.({
        ewayBillNo: foundNo,
        ...(foundDt ? { ewayDate: foundDt } : {}),
        ...(foundValid ? { ewayValidUntil: foundValid } : {}),
        ...(foundQr ? { ewayQrPayload: foundQr } : {}),
      });
    }
    setPortalMsg(foundNo ? `Fetched live NIC record for EWB ${foundNo}${foundValid ? ` • Valid upto ${foundValid}` : ""} ✓` : "Fetched portal response ✓");
  }

  async function handleSyncEinvoiceDetails() {
    const cleanIrn = String(props.irnNo || "").trim();
    const json = cleanIrn.length >= 32
      ? await callPortalAction("einvoice_details", {
          irn: cleanIrn,
          ...(props.voucherId ? { voucherId: props.voucherId } : {}),
        })
      : await callPortalAction("einvoice_by_document", {
          docType: effDocType,
          docNo: sanitizeNicDocNo(props.invoiceNumber),
          docDate: toDmyDateIst(props.invoiceDate),
          ...(props.voucherId ? { voucherId: props.voucherId } : {}),
        });
    if (!json) return;
    const raw = (json.gspResponse && typeof json.gspResponse === "object"
      ? (json.gspResponse as Record<string, unknown>).data || json.gspResponse
      : json) as Record<string, unknown>;
    setLiveDetails(raw);
    const irnNo = String(json.irnNo || raw.Irn || raw.irn || "").trim();
    const ackNo = String(json.ackNo || raw.AckNo || raw.ackNo || "").trim();
    const ackDt = String(json.ackDt || raw.AckDt || raw.ackDt || "").trim();
    const signedQr = String(json.signedQr || raw.SignedQRCode || raw.signedQr || "").trim();
    const ewbNo = String(json.ewbNo || raw.EwbNo || raw.ewbNo || "").trim();
    if (irnNo || ackNo || signedQr || ewbNo) {
      props.onEwbMetaUpdated?.({
        ...(irnNo ? { irnNo } : {}),
        ...(ackNo ? { irnAckNo: ackNo } : {}),
        ...(ackDt ? { irnAckDate: ackDt } : {}),
        ...(signedQr ? { irnSignedQr: signedQr } : {}),
        ...(ewbNo ? { ewayBillNo: ewbNo } : {}),
        irnStatus: "ACT",
      });
      if (ewbNo) props.onChangeEwayBillNo(ewbNo);
    }
    setPortalMsg(irnNo ? `Synced IRN/Ack/QR from IRP (${irnNo.slice(0, 16)}...) ✓` : "Fetched IRP response ✓");
  }

  async function handleGenerateEwbFromIrn() {
    const cleanIrn = String(props.irnNo || "").trim();
    if (cleanIrn.length < 32 && !useSandboxMode) {
      setPortalErr("Generate or sync a valid 64-character IRN first.");
      return;
    }
    const json = await callPortalAction("ewaybill_from_irn", {
      irn: cleanIrn || "0".repeat(64),
      transMode: props.transMode || "1",
      distance: Math.max(0, Math.round(distNum)),
      transporterId: transIdTrim || undefined,
      transporterName: props.transporterName.trim() || undefined,
      vehicleNo: cleanVeh || undefined,
      vehicleType: props.vehicleType,
      transDocNo: props.lrNo.trim() || undefined,
      ...(props.voucherId ? { voucherId: props.voucherId } : {}),
    });
    if (!json) return;
    const foundNo = String(json.ewayBillNo || "").trim();
    const foundDt = String(json.ewayDate || "").trim();
    const foundValid = String(json.ewayValidUntil || "").trim();
    const foundQr = String(json.ewayQrPayload || "").trim();
    if (foundNo) {
      props.onChangeEwayBillNo(foundNo);
      props.onEwbMetaUpdated?.({
        ewayBillNo: foundNo,
        ...(foundDt ? { ewayDate: foundDt } : {}),
        ...(foundValid ? { ewayValidUntil: foundValid } : {}),
        ...(foundQr ? { ewayQrPayload: foundQr } : {}),
      });
    }
    setPortalMsg(foundNo ? `Generated EWB ${foundNo} directly from IRN ✓` : "EWB-from-IRN request processed ✓");
  }

  async function handleUpdateVehiclePartB() {
    const cleanEwb = props.ewayBillNo.replace(/\s+/g, "").trim();
    const veh = sanitizeNicVehicleNo(updVehNo || props.vehicleNo);
    const place = (updVehFromPlace || props.pinDistanceMeta?.fromPlace || props.dispatchFromState || "").trim();
    const json = await callPortalAction("ewaybill_update_vehicle", {
      ewaybillNo: cleanEwb || (useSandboxMode ? "351000000123" : ""),
      vehicleNo: veh,
      fromPlace: place,
      fromState: fromStateNum,
      reasonCode: updVehReasonCode,
      reasonRemark: updVehRemark.trim() || "Vehicle updated during transit",
      transMode: props.transMode || "1",
      ...(props.voucherId ? { voucherId: props.voucherId } : {}),
    });
    if (!json) return;
    const newValid = String(json.ewayValidUntil || "").trim();
    props.onChangeVehicleNo(veh);
    props.onEwbMetaUpdated?.({
      ewayBillNo: cleanEwb || String(json.ewayBillNo || ""),
      ...(newValid ? { ewayValidUntil: newValid } : {}),
    });
    setPortalMsg(`Part-B Vehicle updated to ${veh}${newValid ? ` • Valid upto ${newValid}` : ""} ✓`);
  }

  async function handleExtendValidity() {
    const cleanEwb = props.ewayBillNo.replace(/\s+/g, "").trim();
    const fromPin = normalizePincode(extFromPin || props.fromPincode || props.toPincode);
    const fromPlace = (extFromPlace || props.pinDistanceMeta?.fromPlace || props.dispatchFromState || "").trim();
    const fromSt = indianPincodeToState(fromPin)?.stateCode ?? fromStateNum;
    const veh = sanitizeNicVehicleNo(extVehicleNo || props.vehicleNo);
    const json = await callPortalAction("ewaybill_extend", {
      ewaybillNo: cleanEwb || (useSandboxMode ? "351000000123" : ""),
      fromPlace,
      fromPincode: fromPin,
      fromState: fromSt,
      remainingDistance: Number(extRemDist || props.distanceKm || 0),
      consignmentStatus: extStatus,
      vehicleNo: extStatus === "M" ? veh : "",
      transitType: extStatus === "T" ? extTransitType : undefined,
      addressLine1: extAddressLine1.trim() || undefined,
      transMode: props.transMode || "1",
      transDocNo: props.lrNo.trim() || undefined,
      extensionReasonCode: extReasonCode,
      extensionRemark: extRemark.trim() || "Transit delay extension",
    });
    if (!json) return;
    const newValid = String(json.ewayValidUntil || "").trim();
    props.onEwbMetaUpdated?.({
      ewayBillNo: cleanEwb || String(json.ewayBillNo || ""),
      ...(newValid ? { ewayValidUntil: newValid } : {}),
    });
    setPortalMsg(`E-Way Bill ${cleanEwb} validity extended${newValid ? ` — New Valid Upto: ${newValid}` : ""} ✓`);
  }

  async function handleCancelEwb() {
    const cleanEwb = props.ewayBillNo.replace(/\s+/g, "").trim();
    if (!cancelConfirmChecked) {
      setPortalErr("Tick the confirmation checkbox first — cancellation is irreversible.");
      return;
    }
    const json = await callPortalAction("ewaybill_cancel", {
      ewaybillNo: cleanEwb || (useSandboxMode ? "351000000123" : ""),
      cancelReasonCode,
      cancelRemark: cancelRemark.trim() || "Cancelled by taxpayer",
    });
    if (!json) return;
    const cdt = String(json.cancelDate || "").trim();
    props.onEwbMetaUpdated?.({
      ewayBillNo: "",
      cancelled: true,
      ...(cdt ? { cancelDate: cdt } : {}),
    });
    setCancelConfirmChecked(false);
    setPortalMsg(`E-Way Bill ${cleanEwb} CANCELLED on NIC${cdt ? ` (${cdt})` : ""} ✓`);
  }

  const preflightItems =
    props.items && props.items.length > 0
      ? props.items.map((it) => ({ hsnCode: it.hsnCode, taxableAmount: it.taxableAmount, productName: it.name }))
      : [{ hsnCode: "0000", taxableAmount: props.taxableTotal, productName: "Invoice Items" }];
  const preflight = validateEwayPreflight({
    supplyType: effSupplyType,
    subSupplyType: effSubSupplyType,
    subSupplyDesc: effSubSupplyDesc,
    docType: effDocType,
    docNo: effectiveIsImportBoe ? props.boeDocNo || "" : props.invoiceNumber,
    docDate: toDmyDateIst(effectiveIsImportBoe ? props.boeDate || props.invoiceDate : props.invoiceDate),
    fromGstin: effectiveIsImportBoe ? "URP" : props.dispatchFromGstin.trim().toUpperCase(),
    fromAddr1: props.dispatchFromAddress || impPortMeta?.addr1 || "",
    fromPlace: props.pinDistanceMeta?.fromPlace || impPortMeta?.place || props.dispatchFromState || props.dispatchFromAddress,
    fromPincode: effFromPinForCheck,
    fromStateCode: effectiveIsImportBoe ? 99 : fromStateNum,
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
        transMode: effectivePartAOnly ? 0 : Number(props.transMode) || 1,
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
      supplyType: effSupplyType,
      subSupplyType: Number(effSubSupplyType) || 1,
      subSupplyDesc: effSubSupplyDesc || undefined,
      docType: effDocType,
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
      transMode: effectivePartAOnly ? 0 : Number(props.transMode) || 1,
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
              <span className="break-all flex flex-wrap items-center gap-1.5">
                <span>
                  E-Invoice IRN: {props.irnNo}
                  {props.irnAckNo ? ` • Ack: ${props.irnAckNo}` : ""}
                  {props.irnAckDate ? ` (${props.irnAckDate})` : ""}
                </span>
                <span className={`rounded border px-1.5 py-0 font-sans text-[10px] font-bold ${props.irnSignedQr ? "bg-emerald-100 border-emerald-400 text-emerald-900" : "bg-amber-100 border-amber-400 text-amber-900"}`}>
                  {props.irnSignedQr ? "Signed QR ✓" : "QR Missing"}
                </span>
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
          {!preflight.ok && !useSandboxMode ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-950 space-y-0.5">
              <div className="font-bold">NIC Pre-Flight Checks (Fix before Live Generation):</div>
              <ul className="list-disc pl-4 space-y-0.5">
                {preflight.errors.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            </div>
          ) : !useSandboxMode ? (
            <div className="rounded-lg border border-emerald-300 bg-emerald-50/70 px-3 py-1.5 text-[11px] font-semibold text-emerald-900 flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
              NIC E-Way Bill (v1.0.0621) / IRP E-Invoice (v1.1) Ready — All mandatory fields validated.
            </div>
          ) : null}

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

          {/* 4-Tab Action Bar: Generate | Official Original PDF & Details | Extend | Cancel */}
          <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2">
            {(
              [
                { id: "generate", label: "1. Generate / Part-A & B" },
                { id: "official", label: "2. Original NIC PDF & Details" },
                { id: "extend", label: "3. Extend Validity (8h)" },
                { id: "cancel", label: "4. Cancel EWB (<24h)" },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setActiveEwbTab(t.id);
                  setPortalErr(null);
                  setPortalMsg(null);
                }}
                className={`rounded-lg px-3 py-1.5 text-[11px] font-bold border transition ${
                  activeEwbTab === t.id
                    ? t.id === "cancel"
                      ? "bg-rose-600 text-white border-rose-700"
                      : "bg-[#4c3cce] text-white border-[#3f31b8]"
                    : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {portalMsg && (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-[11px] font-bold text-emerald-900">
              {portalMsg}
            </div>
          )}
          {portalErr && (
            <div role="alert" className="rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2 text-[11px] font-bold text-rose-900">
              {portalErr}
            </div>
          )}

          {activeEwbTab === "official" && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3">
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-950">
                Fetch Official Original E-Way Bill PDF &amp; Live Portal Record (NIC / GSP)
              </div>
              {props.savedOfficialEwbPdfUrl && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-400 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-950">
                  <span className="inline-flex items-center gap-1.5 font-bold">
                    <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
                    Official Portal EWB PDF Saved in DB ✓ — {props.savedOfficialEwbPdfName || "Original NIC PDF"}
                  </span>
                  <a
                    href={props.savedOfficialEwbPdfUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1 text-[10.5px] font-bold text-white hover:bg-emerald-500"
                  >
                    <FileDown className="h-3 w-3" /> Open / Download Original PDF
                  </a>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={portalBusy}
                  onClick={() => void handleDownloadOfficialNicPdf("regular")}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#4c3cce] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#3f31b8] disabled:opacity-50"
                >
                  <FileDown className="h-4 w-4" />
                  {portalBusy ? "Fetching..." : "Download Official NIC PDF (Regular)"}
                </button>
                <button
                  type="button"
                  disabled={portalBusy}
                  onClick={() => void handleDownloadOfficialNicPdf("detailed")}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <FileDown className="h-4 w-4" />
                  {portalBusy ? "Fetching..." : "Download Official NIC PDF (Detailed)"}
                </button>
                <button
                  type="button"
                  disabled={portalBusy}
                  onClick={() => void handleFetchLiveDetails("details")}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-indigo-300 bg-white px-4 py-2 text-xs font-bold text-indigo-900 hover:bg-indigo-50 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${portalBusy ? "animate-spin" : ""}`} />
                  Fetch Live Details by EWB No.
                </button>
                <button
                  type="button"
                  disabled={portalBusy}
                  onClick={() => void handleFetchLiveDetails("lookup")}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-bold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Lookup EWB by Doc ({effDocType} #{effectiveIsImportBoe ? props.boeDocNo || "—" : props.invoiceNumber})
                </button>
                <button
                  type="button"
                  disabled={portalBusy}
                  onClick={() => void handleSyncEinvoiceDetails()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-2 text-xs font-bold text-emerald-950 hover:bg-emerald-100 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${portalBusy ? "animate-spin" : ""}`} />
                  Sync IRN / Ack / QR from IRP
                </button>
                <button
                  type="button"
                  disabled={portalBusy || (!props.irnNo && !useSandboxMode)}
                  onClick={() => void handleGenerateEwbFromIrn()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  <Truck className="h-3.5 w-3.5" />
                  Generate EWB from IRN
                </button>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
                <div className="text-[10.5px] font-extrabold uppercase tracking-wider text-slate-800">
                  Update Vehicle No. (Part-B Transit Update)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                  <input
                    value={updVehNo}
                    onChange={(e) => setUpdVehNo(e.target.value.toUpperCase())}
                    placeholder={props.vehicleNo || "New Vehicle No."}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs uppercase"
                  />
                  <input
                    value={updVehFromPlace}
                    onChange={(e) => setUpdVehFromPlace(e.target.value)}
                    placeholder={props.pinDistanceMeta?.fromPlace || "From Place"}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                  <select
                    value={updVehReasonCode}
                    onChange={(e) => setUpdVehReasonCode(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-semibold"
                  >
                    <option value="1">1 — Due to Break Down</option>
                    <option value="2">2 — Due to Transshipment</option>
                    <option value="3">3 — Others</option>
                    <option value="4">4 — First Time</option>
                  </select>
                  <button
                    type="button"
                    disabled={portalBusy}
                    onClick={() => void handleUpdateVehiclePartB()}
                    className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-extrabold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                  >
                    {portalBusy ? "Updating..." : "Update Vehicle (Part-B)"}
                  </button>
                </div>
                <input
                  value={updVehRemark}
                  onChange={(e) => setUpdVehRemark(e.target.value)}
                  placeholder="Transit remark (optional, e.g. Transshipment at Jaipur hub)"
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px]"
                />
              </div>
              {liveDetails && (
                <pre className="max-h-56 overflow-auto rounded-lg border border-slate-300 bg-slate-950 p-3 text-[10px] font-mono text-emerald-200">
                  {JSON.stringify(liveDetails, null, 2)}
                </pre>
              )}
              <div className="text-[10.5px] text-slate-600">
                Calls official <code>POST /v1/ewaybill/pdf</code> (`format: &quot;base64&quot;`) &amp; <code>/v1/ewaybill/details</code> so you get the genuine government printout directly from NIC — automatically archived inside VPS storage &amp; PostgreSQL <code>voucher_attachments</code> alongside this voucher so it never mismatches system PDFs.
              </div>
            </div>
          )}

          {activeEwbTab === "extend" && (
            <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-4 space-y-3">
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-sky-950">
                Extend E-Way Bill Validity (Window: 8 Hours Before to 8 Hours After Expiry)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <label className="space-y-0.5">
                  <span className="block text-[10px] font-bold text-slate-700">Remaining Distance (km) *</span>
                  <input
                    type="number"
                    min={1}
                    max={4000}
                    value={extRemDist}
                    onChange={(e) => setExtRemDist(e.target.value)}
                    placeholder={props.distanceKm || "e.g. 120"}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="block text-[10px] font-bold text-slate-700">Current From Place *</span>
                  <input
                    value={extFromPlace}
                    onChange={(e) => setExtFromPlace(e.target.value)}
                    placeholder={props.pinDistanceMeta?.fromPlace || "e.g. New Delhi"}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="block text-[10px] font-bold text-slate-700">Current From PIN (6-digit) *</span>
                  <input
                    maxLength={6}
                    value={extFromPin}
                    onChange={(e) => setExtFromPin(normalizePincode(e.target.value))}
                    placeholder={props.fromPincode || "e.g. 110037"}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs font-bold"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="block text-[10px] font-bold text-slate-700">Consignment Status *</span>
                  <select
                    value={extStatus}
                    onChange={(e) => setExtStatus(e.target.value as "M" | "T")}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                  >
                    <option value="M">M — In Movement (Vehicle Moving)</option>
                    <option value="T">T — In Transit (Warehouse / Parked)</option>
                  </select>
                </label>
                {extStatus === "M" ? (
                  <label className="space-y-0.5">
                    <span className="block text-[10px] font-bold text-slate-700">Vehicle No. *</span>
                    <input
                      value={extVehicleNo}
                      onChange={(e) => setExtVehicleNo(e.target.value.toUpperCase())}
                      placeholder={props.vehicleNo || "e.g. DL01AB1234"}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs uppercase"
                    />
                  </label>
                ) : (
                  <label className="space-y-0.5">
                    <span className="block text-[10px] font-bold text-slate-700">Transit Type *</span>
                    <select
                      value={extTransitType}
                      onChange={(e) => setExtTransitType(e.target.value as "R" | "W" | "O")}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                    >
                      {EWAY_TRANSIT_TYPES.map((tt) => (
                        <option key={tt.code} value={tt.code}>{tt.label}</option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="space-y-0.5">
                  <span className="block text-[10px] font-bold text-slate-700">Extension Reason Code *</span>
                  <select
                    value={extReasonCode}
                    onChange={(e) => setExtReasonCode(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                  >
                    {EWAY_EXTEND_REASONS.map((r) => (
                      <option key={r.code} value={r.code}>{r.label}</option>
                    ))}
                  </select>
                </label>
                <label className="space-y-0.5 sm:col-span-2">
                  <span className="block text-[10px] font-bold text-slate-700">Extension Remark *</span>
                  <input
                    value={extRemark}
                    onChange={(e) => setExtRemark(e.target.value)}
                    placeholder="e.g. Heavy highway traffic / vehicle breakdown"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </label>
                {extStatus === "T" && (
                  <label className="space-y-0.5">
                    <span className="block text-[10px] font-bold text-slate-700">Current Warehouse / Location</span>
                    <input
                      value={extAddressLine1}
                      onChange={(e) => setExtAddressLine1(e.target.value)}
                      placeholder="Transit address line 1"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                  </label>
                )}
              </div>
              <button
                type="button"
                disabled={portalBusy}
                onClick={() => void handleExtendValidity()}
                className="rounded-lg bg-sky-700 px-4 py-2 text-xs font-bold text-white hover:bg-sky-600 disabled:opacity-50"
              >
                {portalBusy ? "Extending..." : "Extend E-Way Bill Validity"}
              </button>
            </div>
          )}

          {activeEwbTab === "cancel" && (
            <div className="rounded-xl border-2 border-rose-300 bg-rose-50/70 p-4 space-y-3">
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-rose-900">
                Cancel E-Way Bill (Irreversible — Strictly Within 24 Hours of Generation)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="space-y-0.5">
                  <span className="block text-[10px] font-bold text-rose-900">Cancel Reason Code *</span>
                  <select
                    value={cancelReasonCode}
                    onChange={(e) => setCancelReasonCode(e.target.value)}
                    className="w-full rounded-lg border border-rose-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
                  >
                    {EWAY_CANCEL_REASONS.map((r) => (
                      <option key={r.code} value={r.code}>{r.label}</option>
                    ))}
                  </select>
                </label>
                <label className="space-y-0.5">
                  <span className="block text-[10px] font-bold text-rose-900">Cancellation Remark *</span>
                  <input
                    value={cancelRemark}
                    onChange={(e) => setCancelRemark(e.target.value)}
                    placeholder="e.g. Wrong Doc No. / Duplicate generated"
                    className="w-full rounded-lg border border-rose-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </label>
              </div>
              <label className="inline-flex items-center gap-2 text-[11px] font-bold text-rose-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cancelConfirmChecked}
                  onChange={(e) => setCancelConfirmChecked(e.target.checked)}
                  className="accent-rose-600"
                />
                I confirm cancellation of E-Way Bill {props.ewayBillNo || "—"} on the NIC portal (cannot be undone).
              </label>
              <div>
                <button
                  type="button"
                  disabled={portalBusy || !cancelConfirmChecked}
                  onClick={() => void handleCancelEwb()}
                  className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-bold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  {portalBusy ? "Cancelling..." : "Confirm & Cancel E-Way Bill"}
                </button>
              </div>
            </div>
          )}

          {activeEwbTab === "generate" && (
            <>
              {/* Document / Supply / Sub-Supply Preset Bar (Supports INV, BOE, Credit Note CNT, Debit Note OTH+8, CHL, BIL) */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-slate-700">
                    Document &amp; Supply Type (Invoice / BOE / Credit Note / Debit Note)
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {(
                      [
                        { id: "INV", label: "Tax Invoice (INV)" },
                        { id: "BOE", label: "Import BOE" },
                        { id: "CNT", label: "Credit Note (CNT)" },
                        { id: "DBN", label: "Debit Note (OTH+8)" },
                        { id: "CHL", label: "Challan (CHL)" },
                        { id: "BIL", label: "Bill of Supply" },
                      ] as const
                    ).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setDocPresetOverride(p.id);
                          setSupplyOverride("AUTO");
                          setSubSupplyOverride("");
                          setSubSupplyDescOverride(p.id === "DBN" ? "Debit Note / Return" : "");
                        }}
                        className={`rounded-md px-2 py-0.5 text-[10px] font-bold border ${
                          activePreset === p.id
                            ? "bg-[#4c3cce] text-white border-[#3f31b8]"
                            : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <select
                    value={effSupplyType}
                    onChange={(e) => setSupplyOverride(e.target.value as "O" | "I")}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold"
                  >
                    <option value="O">O — Outward</option>
                    <option value="I">I — Inward</option>
                  </select>
                  <select
                    value={effSubSupplyType}
                    onChange={(e) => setSubSupplyOverride(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold"
                  >
                    {EWAY_SUB_SUPPLY_TYPES.map((st) => (
                      <option key={st.id} value={String(st.id)}>
                        {st.id} — {st.label}
                      </option>
                    ))}
                  </select>
                  {effSubSupplyType === "8" ? (
                    <input
                      value={effSubSupplyDesc}
                      onChange={(e) => setSubSupplyDescOverride(e.target.value)}
                      placeholder="Sub-Supply Reason (min 3 chars)"
                      className="rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-semibold"
                    />
                  ) : (
                    <div className="flex items-center text-[10.5px] font-mono text-slate-600 px-1">
                      NIC: {effSupplyType} / Sub {effSubSupplyType} / Doc {effDocType}
                    </div>
                  )}
                </div>
                {activePreset === "DBN" && (
                  <div className="text-[10px] font-semibold text-indigo-800">
                    NIC E-Way Bill API rejects <code>docType=&quot;DBN&quot;</code>; Debit Note / Purchase Return is mapped automatically to NIC-valid <code>docType=&quot;OTH&quot;</code> + <code>subSupplyType=&quot;8&quot;</code> (&quot;Debit Note / Return&quot;).
                  </div>
                )}
              </div>

          {effectiveIsImportBoe && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[10.5px] font-extrabold uppercase tracking-wider text-indigo-950">
                  Import BOE Document &amp; Port Details (docType: BOE • GSTR-2A / 2B / IMS: IMPG)
                </div>
                <span className="rounded-full bg-emerald-100 border border-emerald-300 px-2 py-0.5 text-[9.5px] font-bold text-emerald-900">
                  IMPG Recon Ready
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <label className="space-y-0.5">
                  <span className="block text-[10px] font-bold text-indigo-900">Document No. = BOE No. *</span>
                  <input
                    value={props.boeDocNo || ""}
                    onChange={(e) => props.onChangeBoeDocNo?.(e.target.value)}
                    readOnly={!props.onChangeBoeDocNo}
                    placeholder="Enter Bill of Entry No."
                    className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="block text-[10px] font-bold text-indigo-900">Document Date = BOE Date *</span>
                  <input
                    type="date"
                    value={props.boeDate && /^\d{4}-\d{2}-\d{2}$/.test(props.boeDate) ? props.boeDate : ""}
                    onChange={(e) => props.onChangeBoeDate?.(e.target.value)}
                    readOnly={!props.onChangeBoeDate}
                    className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 font-mono text-xs font-bold text-slate-900"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="block text-[10px] font-bold text-indigo-900">Port Code / ID</span>
                  <input
                    value={props.boePortCode || ""}
                    onChange={(e) => props.onChangeBoePortCode?.(e.target.value.toUpperCase())}
                    readOnly={!props.onChangeBoePortCode}
                    placeholder="e.g. INDEL4 / INCML6"
                    className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 font-mono text-xs font-bold uppercase text-slate-900"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="block text-[10px] font-bold text-indigo-900">Port Address</span>
                  <input
                    value={props.boePortAddress || impPortMeta?.addr1 || ""}
                    onChange={(e) => props.onChangeBoePortAddress?.(e.target.value)}
                    readOnly={!props.onChangeBoePortAddress}
                    placeholder="Customs Port / ICD Address"
                    className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                  />
                </label>
              </div>
              <div className="text-[10px] font-semibold text-indigo-800">
                Sent to NIC as: <strong>BOE #{props.boeDocNo || "—"}</strong> dt{" "}
                <strong>{toDmyDateIst(props.boeDate || props.invoiceDate)}</strong>
                {props.boePortCode ? ` • Port ${props.boePortCode}` : ""}
                {props.boeChallanNo ? ` • Challan ${props.boeChallanNo}` : ""}
                {props.boeBlNo ? ` • BL/AWB ${props.boeBlNo}` : ""}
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
              <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-950 space-y-1">
                <div className="font-semibold">
                  Part-A Only Mode active — <strong>Vehicle No., Transport Mode &amp; LR Doc</strong> are omitted from the NIC API &amp; JSON (prevents Error <code>303: Vehicle number is required</code>).
                </div>
                {!transIdTrim && (
                  <div className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[10.5px] text-amber-950">
                    <strong>No Vehicle No. &amp; No Transporter ID:</strong> Live NIC Road E-Way Bill requires either a <strong>15-char Transporter ID</strong> (for Part-A Slip) or a <strong>Vehicle No.</strong> (Rule 138 / Error 604) — OR switch to <strong>Rail / Air / Ship (2/3/4)</strong> with LR/AWB/BL No. Meanwhile you can still <strong>Save Invoice, Generate IRN (E-Invoice), and Download Draft Part-A JSON / PDF</strong> right now!
                  </div>
                )}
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
                {transIdValid && transCacheNote && (
                  <div className="text-[10px] text-emerald-700 font-semibold mt-0.5">
                    ✓ {transCacheNote}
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
          </>
          )}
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
                props.onGenerateEway({
                  testMode: useSandboxMode,
                  partAOnly: effectivePartAOnly,
                  supplyType: effSupplyType,
                  subSupplyType: effSubSupplyType,
                  subSupplyDesc: effSubSupplyDesc || undefined,
                  docType: effDocType,
                });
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
