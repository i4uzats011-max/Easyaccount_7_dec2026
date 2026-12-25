"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Copy,
  Database,
  Download,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FolderOpen,
  Landmark,
  MapPin,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
  Truck,
  Undo2,
  Upload,
  UserCheck,
  Wrench,
} from "lucide-react";
import { TdsWorkingPanel } from "./TdsWorkingPanel";
import type { Entity, InventoryItem } from "@/db/schema";
import type { ContainerBundleDraft } from "@/lib/container-bundle-parser";
import type { SemanticItemMappingResult } from "@/lib/item-semantic-mapper";
import {
  buildNicBoeEwayBillJson,
  computeDefaultBoeLineTaxableAmounts,
  ICD_PORT_DIRECTORY,
  ICD_ROUTE_DISTANCE_KM,
  KNOWN_BOE_TRANSPORTERS,
  validateNicBoeEwayJson,
  type NicEwayBillPayload,
} from "@/lib/eway-boe-json";
import {
  buildTallyImportWorkbookXlsx,
} from "@/lib/tally-workbook-export";
import {
  buildTallyImportPurchaseXml,
  decodeUploadedTextBytes,
  matchBoeLinesToTallyMaster,
  parseTallyMasterUploadText,
  type TallyMasterParseReport,
  type TallyMasterStockCandidate,
} from "@/lib/tally-stock-matcher";
import { GST_STATE_CODES } from "@/lib/gstin-utils";
import {
  computeEwayValidityDays,
  estimateLocalPinDistanceKm,
  extractCityFromPinHint,
  indianPincodeToState,
  isValidIndianPincode,
} from "@/lib/pincode-utils";

interface EditableEwayRow {
  itemNo: number;
  productName: string;
  productDesc: string;
  hsnCode: string;
  quantity: number;
  qtyUnit: string;
  altQty: number;
  altUnit: string;
  rateForex: number;
  amountForex: number;
  basicAmountInr: number;
  assessableValueInr: number;
  bcdRate: number;
  bcdAmountInr: number;
  swsAmountInr: number;
  caidcAmountInr: number;
  otherCustomDutyInr: number;
  taxableAmount: number;
  igstRate: number;
  godownName: string;
  matchedMasterId: string | null;
  confidence: number;
  method: string;
  createNewInXml: boolean;
  stockGroupParent: string;
  hsnChangedFromMaster: boolean;
  tallyMatchNote: string;
  tallySuggestions: Array<{
    name: string;
    baseUnit: string;
    hsnCode: string;
    parentGroup: string;
    score: number;
  }>;
}

const PUBLIC_TALLY_MASTER_STORAGE_KEY = "erp_tally_stock_master_v1";

export interface UtilitiesPanelProps {
  publicMode?: boolean;
  defaultTool?: "boe_eway_json" | "tds_working";
  tenantId?: string;
  entities?: Entity[];
  selectedEntityId?: string;
  onSelectEntityId?: (id: string) => void;
  inventoryItems?: InventoryItem[];
  onOpenCreatePurchaseWithBundle?: (bundle: {
    draft: ContainerBundleDraft;
    itemMappings: SemanticItemMappingResult[];
    files: File[];
    masterAutoMap: boolean;
  }) => void;
  onStatus?: (msg: string) => void;
  onError?: (msg: string | null) => void;
}

const PUBLIC_PROFILE_STORAGE_KEY = "erp_public_boe_profile_v1";

function fmtInr(n: number): string {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function UtilitiesPanel({
  publicMode = false,
  defaultTool = "boe_eway_json",
  tenantId = "",
  entities = [],
  selectedEntityId = "",
  onSelectEntityId,
  inventoryItems = [],
  onOpenCreatePurchaseWithBundle,
  onStatus,
  onError,
}: UtilitiesPanelProps) {
  const currentEntity = useMemo(
    () => entities.find((e) => e.id === selectedEntityId) ?? entities[0] ?? null,
    [entities, selectedEntityId]
  );

  const [activeTool, setActiveTool] = useState<"boe_eway_json" | "tds_working">(defaultTool);
  const [workflowTab, setWorkflowTab] = useState<"missing" | "profiles" | "items" | "json">("missing");
  const [lastSeedDefaultPayload, setLastSeedDefaultPayload] = useState<NicEwayBillPayload | null>(null);
  const [historyPast, setHistoryPast] = useState<string[]>([]);
  const [historyFuture, setHistoryFuture] = useState<string[]>([]);
  const sessionUploadRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [distanceBusy, setDistanceBusy] = useState(false);
  const [localStatus, setLocalStatus] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);
  const [filesSummary, setFilesSummary] = useState<
    Array<{ fileName: string; role: string; sizeBytes: number; summary: string }>
  >([]);
  const [missingSignals, setMissingSignals] = useState<string[]>([]);
  const [draft, setDraft] = useState<ContainerBundleDraft | null>(null);
  const [itemMappings, setItemMappings] = useState<SemanticItemMappingResult[]>([]);
  const [masterAutoMap, setMasterAutoMap] = useState(!publicMode);
  const [showRawJson, setShowRawJson] = useState(true);
  const [taxManuallyEdited, setTaxManuallyEdited] = useState(false);

  // NIC Transaction Sub-Type (1=Regular, 2=BillTo-ShipTo, 3=BillFrom-DispatchFrom, 4=Combination of 2&3)
  const [transType, setTransType] = useState<1 | 2 | 3 | 4>(1);
  const [shipSameAsReg, setShipSameAsReg] = useState(true);

  // Seller / Foreign Exporter + Customs Port Dispatch Profile (From)
  const [docNo, setDocNo] = useState("");
  const [docDateIso, setDocDateIso] = useState("");
  const [portCode, setPortCode] = useState("INCML6");
  const [fromAddr1, setFromAddr1] = useState(ICD_PORT_DIRECTORY.INCML6.addr1);
  const [fromAddr2, setFromAddr2] = useState("0");
  const [fromPlace, setFromPlace] = useState(ICD_PORT_DIRECTORY.INCML6.place);
  const [fromPincode, setFromPincode] = useState(String(ICD_PORT_DIRECTORY.INCML6.pincode));
  const [fromStateCode, setFromStateCode] = useState<number>(99);
  const [actualFromStateCode, setActualFromStateCode] = useState<number>(ICD_PORT_DIRECTORY.INCML6.stateCode);
  const [supplierName, setSupplierName] = useState("");
  const [fromGstin, setFromGstin] = useState("URP");

  // Purchaser Registered Party Profile (Bill To) — separate from Ship To!
  const [userGstin, setUserGstin] = useState("");
  const [consigneeName, setConsigneeName] = useState("");
  const [regAddr1, setRegAddr1] = useState("");
  const [regAddr2, setRegAddr2] = useState("");
  const [regPlace, setRegPlace] = useState("NEW DELHI");
  const [regPincode, setRegPincode] = useState("");
  const [toStateCode, setToStateCode] = useState<number>(7);

  // Actual Ship To / Delivery Warehouse Address (where goods are dispatched to)
  const [consigneeAddr1, setConsigneeAddr1] = useState("");
  const [consigneeAddr2, setConsigneeAddr2] = useState("");
  const [consigneePlace, setConsigneePlace] = useState("NEW DELHI");
  const [consigneePincode, setConsigneePincode] = useState("");
  const [actualToStateCode, setActualToStateCode] = useState<number>(7);

  const [routePlaceInfo, setRoutePlaceInfo] = useState<{ fromPlace: string; toPlace: string; source: string } | null>(null);

  // Transport & Missing Dispatch Fields (often absent in BOE / Packing List PDFs)
  const [transMode, setTransMode] = useState<number>(1);
  const [transporterName, setTransporterName] = useState("");
  const [transporterId, setTransporterId] = useState("");
  const [transDocNo, setTransDocNo] = useState("");
  const [transDocDateIso, setTransDocDateIso] = useState("");
  const [vehicleNo, setVehicleNo] = useState("");
  const [vehicleType, setVehicleType] = useState<"R" | "O">("R");
  const [transDistanceKm, setTransDistanceKm] = useState("169");
  const [fineOthValue, setFineOthValue] = useState("0");

  const [rows, setRows] = useState<EditableEwayRow[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tallyMasterInputRef = useRef<HTMLInputElement | null>(null);

  // Tally Master Knowledge + XML / V1-V3 Sheet2 Export Config
  const [invoiceNo, setInvoiceNo] = useState("");
  const [currencyCode, setCurrencyCode] = useState("USD");
  const [exchangeRateStr, setExchangeRateStr] = useState("85.5");
  const [godownName, setGodownName] = useState("Main Location");
  const [purchaseLedgerName, setPurchaseLedgerName] = useState("IMPORT PURCHASE");
  const [dutyPayableLedgerName, setDutyPayableLedgerName] = useState("DUTY PAYABLE");
  const [bcdLedgerName, setBcdLedgerName] = useState("BCD");
  const [swsLedgerName, setSwsLedgerName] = useState("SWS 10% NEW");
  const [uploadedMasterItems, setUploadedMasterItems] = useState<TallyMasterStockCandidate[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const raw = window.localStorage.getItem(PUBLIC_TALLY_MASTER_STORAGE_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw) as Array<[string, string, string, string, string, number]>;
      return Array.isArray(arr)
        ? arr.map((x, idx) => ({
            id: `local-${idx + 1}`,
            name: x[0],
            parentGroup: x[1] || "Check",
            baseUnit: x[2] || "PCS",
            additionalUnit: x[3] || "",
            hsnCode: x[4] || "",
            gstRate: Number(x[5] ?? 18),
          }))
        : [];
    } catch {
      return [];
    }
  });
  const [tallyMasterReport, setTallyMasterReport] = useState<TallyMasterParseReport | null>(null);

  const effectiveTallyMaster = useMemo<TallyMasterStockCandidate[]>(() => {
    if (uploadedMasterItems.length > 0) return uploadedMasterItems;
    if (!publicMode && inventoryItems.length > 0) {
      return inventoryItems.map((it) => {
        let extraAlt = "";
        try {
          const parsed = JSON.parse(it.extra_units || "[]");
          if (Array.isArray(parsed) && typeof parsed[0] === "string") {
            extraAlt = parsed[0].toUpperCase();
          }
        } catch {}
        return {
          id: it.id,
          name: it.name,
          parentGroup: it.stock_group_name || "Check",
          baseUnit: (it.unit || "PCS").toUpperCase(),
          additionalUnit: extraAlt,
          hsnCode: (it.hsn_code || "").replace(/\D/g, ""),
          gstRate: Number(it.gst_rate || 18),
        };
      });
    }
    return [];
  }, [uploadedMasterItems, publicMode, inventoryItems]);

  function notifyOk(msg: string) {
    setLocalStatus(msg);
    setLocalError(null);
    onStatus?.(msg);
  }

  function notifyErr(msg: string | null) {
    setLocalError(msg);
    if (msg) setLocalStatus(null);
    onError?.(msg);
  }

  function readSavedPublicProfile(): Partial<{
    userGstin: string;
    consigneeName: string;
    regAddr1: string;
    regAddr2: string;
    regPlace: string;
    regPincode: string;
    shipSameAsReg: boolean;
    consigneeAddr1: string;
    consigneeAddr2: string;
    consigneePlace: string;
    consigneePincode: string;
    transType: 1 | 2 | 3 | 4;
    transporterName: string;
    transporterId: string;
    vehicleNo: string;
  }> {
    if (typeof window === "undefined") return {};
    try {
      const raw = window.localStorage.getItem(PUBLIC_PROFILE_STORAGE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  function savePublicProfileToBrowser() {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(
        PUBLIC_PROFILE_STORAGE_KEY,
        JSON.stringify({
          userGstin,
          consigneeName,
          regAddr1,
          regAddr2,
          regPlace,
          regPincode,
          shipSameAsReg,
          consigneeAddr1,
          consigneeAddr2,
          consigneePlace,
          consigneePincode,
          transType,
          transporterName,
          transporterId,
          vehicleNo,
        })
      );
      notifyOk("Saved Purchaser Registered Office, Ship-To & Transporter profile locally ✓");
    } catch {
      notifyErr("Could not save profile to local browser storage");
    }
  }

  function seedFromParsedBundle(
    parsedDraft: ContainerBundleDraft,
    mappings: SemanticItemMappingResult[],
    defaultPayload?: NicEwayBillPayload
  ) {
    const b = defaultPayload?.billLists?.[0];
    const pk = (parsedDraft.portCode || "INCML6").trim().toUpperCase();
    const portMeta = ICD_PORT_DIRECTORY[pk] || ICD_PORT_DIRECTORY.INCML6;
    const saved = readSavedPublicProfile();

    setDraft(parsedDraft);
    setItemMappings(mappings);
    setLastSeedDefaultPayload(defaultPayload ?? null);
    setHistoryPast([]);
    setHistoryFuture([]);
    setTaxManuallyEdited(false);

    setDocNo(parsedDraft.boeOrShippingBillNo || parsedDraft.invoiceNo || "");
    setInvoiceNo(parsedDraft.invoiceNo || parsedDraft.boeOrShippingBillNo || "");
    setCurrencyCode((parsedDraft.currencyCode || "USD").toUpperCase());
    setExchangeRateStr(String(Number(parsedDraft.exchangeRate || 85.5)));
    setDocDateIso(parsedDraft.boeOrShippingBillDate || parsedDraft.postingDate || "");
    setTransDocDateIso(parsedDraft.postingDate || parsedDraft.boeOrShippingBillDate || "");
    setPortCode(pk);
    setFromAddr1(b?.fromAddr1 || parsedDraft.portHeaderAddress || portMeta.addr1);
    setFromAddr2(b?.fromAddr2 || "0");
    setFromPlace(b?.fromPlace || parsedDraft.portPlace || portMeta.place);
    const resolvedFromPin = String(b?.fromPincode || parsedDraft.fromPincode || portMeta.pincode);
    setFromPincode(resolvedFromPin);
    setFromStateCode(b?.fromStateCode || 99);
    const fromPinSt = indianPincodeToState(resolvedFromPin);
    setActualFromStateCode(b?.actualFromStateCode || fromPinSt?.stateCode || portMeta.stateCode);
    setFromGstin(b?.fromGstin || "URP");
    setSupplierName(parsedDraft.partyName || b?.fromTrdName || "");

    const gst = (parsedDraft.consigneeGstin || currentEntity?.gstin || b?.userGstin || saved.userGstin || "").toUpperCase();
    const toName = parsedDraft.consigneeName || currentEntity?.name || b?.toTrdName || saved.consigneeName || "";
    const resolvedRegPin = String(
      parsedDraft.toPincode || currentEntity?.pincode || saved.regPincode || (b?.toPincode && b.toPincode !== 110042 ? b.toPincode : "") || b?.toPincode || ""
    );
    const resolvedRegAddr1 = b?.toAddr1 || saved.regAddr1 || parsedDraft.consigneeAddress || currentEntity?.address || "";
    const resolvedRegAddr2 = b?.toAddr2 && b.toAddr2 !== "0" ? b.toAddr2 : saved.regAddr2 || "";
    const resolvedRegPlace = b?.toPlace || saved.regPlace || extractCityFromPinHint(resolvedRegPin) || "NEW DELHI";

    const gstStNum = /^[0-9]{2}/.test(gst) ? Number(gst.slice(0, 2)) : 0;
    const regPinSt = indianPincodeToState(resolvedRegPin);
    const derivedBillState = gstStNum >= 1 && gstStNum <= 38 ? gstStNum : regPinSt?.stateCode ?? 7;

    const useSameShip = saved.shipSameAsReg !== undefined ? Boolean(saved.shipSameAsReg) : true;
    const shipPin = useSameShip ? resolvedRegPin : saved.consigneePincode || resolvedRegPin;
    const shipPinSt = indianPincodeToState(shipPin);

    setUserGstin(gst);
    setConsigneeName(toName);
    setRegAddr1(resolvedRegAddr1);
    setRegAddr2(resolvedRegAddr2);
    setRegPlace(resolvedRegPlace);
    setRegPincode(resolvedRegPin);
    setToStateCode(derivedBillState);

    setShipSameAsReg(useSameShip);
    setConsigneeAddr1(useSameShip ? resolvedRegAddr1 : saved.consigneeAddr1 || resolvedRegAddr1);
    setConsigneeAddr2(useSameShip ? resolvedRegAddr2 : saved.consigneeAddr2 || resolvedRegAddr2);
    setConsigneePlace(useSameShip ? resolvedRegPlace : saved.consigneePlace || extractCityFromPinHint(shipPin) || resolvedRegPlace);
    setConsigneePincode(shipPin);
    setActualToStateCode(shipPinSt?.stateCode || b?.actualToStateCode || derivedBillState);

    const derivedTransType: 1 | 2 | 3 | 4 =
      saved.transType && [1, 2, 3, 4].includes(saved.transType)
        ? saved.transType
        : !useSameShip || (shipPinSt?.stateCode && shipPinSt.stateCode !== derivedBillState)
          ? 2
          : ((b?.transType as 1 | 2 | 3 | 4) || 1);
    setTransType(derivedTransType);

    if (saved.transporterName && !transporterName) setTransporterName(saved.transporterName);
    if (saved.transporterId && !transporterId) setTransporterId(saved.transporterId);
    if (saved.vehicleNo && !vehicleNo) setVehicleNo(saved.vehicleNo);

    setFineOthValue(String(parsedDraft.fineInr || 0));
    const routeDist =
      ICD_ROUTE_DISTANCE_KM[`${resolvedFromPin}->${shipPin}`] ||
      estimateLocalPinDistanceKm(resolvedFromPin, shipPin);
    setTransDistanceKm(String(routeDist || parsedDraft.distanceKm || b?.transDistance || 169));

    const defaultLineTaxables = computeDefaultBoeLineTaxableAmounts(parsedDraft);
    const exRateNum = Number(parsedDraft.exchangeRate || 85.5) || 1;
    const masterMatchResults = matchBoeLinesToTallyMaster(
      parsedDraft.lines.map((l, idx) => ({
        itemName: (parsedDraft.rawBoeDescriptions?.[idx] || l.itemName || "").trim(),
        hsnCode: l.hsnCode,
        unit: l.unit,
      })),
      effectiveTallyMaster
    );

    const mappedRows: EditableEwayRow[] = parsedDraft.lines.map((l, idx) => {
      const m = mappings[idx];
      const tm = masterMatchResults[idx];
      const defaultLineTax = defaultLineTaxables[idx] ?? 0;
      const taxable = b?.itemList?.[idx]?.taxableAmount ?? defaultLineTax;
      const rawBoeDesc = (parsedDraft.rawBoeDescriptions?.[idx] || l.itemName || "").trim();
      const autoName = (tm?.matchedName && !tm.createNewInXml
        ? tm.matchedName
        : m?.matchedMasterItemName || l.itemName || ""
      ).trim();
      const qtyVal = Number(l.qty || 1);
      const basicInrVal = Number(
        Number(l.basicAmountInr || l.assessableValueInr || 0).toFixed(2)
      );
      const amtFxVal =
        l.amountForex && l.amountForex > 0
          ? Number(l.amountForex)
          : (parsedDraft.currencyCode || "USD").toUpperCase() !== "INR" && exRateNum > 0
            ? Number((basicInrVal / exRateNum).toFixed(4))
            : basicInrVal;
      const rateFxVal =
        l.rateForex && l.rateForex > 0
          ? Number(l.rateForex)
          : qtyVal > 0
            ? Number((amtFxVal / qtyVal).toFixed(6))
            : 0;

      return {
        itemNo: idx + 1,
        productName: masterAutoMap ? autoName : rawBoeDesc || l.itemName,
        productDesc: rawBoeDesc || l.itemName,
        hsnCode: (l.hsnCode || "8471").replace(/\D/g, "").slice(0, 8),
        quantity: qtyVal,
        qtyUnit: (l.unit || "PCS").toUpperCase(),
        altQty: Number(l.altQty || 0),
        altUnit: (l.altUnit || "").toUpperCase(),
        rateForex: rateFxVal,
        amountForex: amtFxVal,
        basicAmountInr: basicInrVal,
        assessableValueInr: Number(Number(l.assessableValueInr || l.basicAmountInr || 0).toFixed(2)),
        bcdRate: Number(l.customDutyPct || 0),
        bcdAmountInr: Number(Number(l.bcdAmountInr || 0).toFixed(2)),
        swsAmountInr: Number(Number(l.swsAmountInr || 0).toFixed(2)),
        caidcAmountInr: Number(Number(l.caidcAmountInr || 0).toFixed(2)),
        otherCustomDutyInr: Number(Number(l.otherCustomDutyInr || 0).toFixed(2)),
        taxableAmount: Number(Number(taxable).toFixed(2)),
        igstRate: Number(l.gstRate || 18),
        godownName: (l.godownName || godownName || "Main Location").trim(),
        matchedMasterId: tm?.matchedCandidate?.id || m?.matchedMasterItemId || null,
        confidence: tm?.matchedCandidate ? tm.confidence : m?.confidence || 0,
        method: tm?.matchedCandidate ? tm.matchType : m?.method || "NEW_ITEM",
        createNewInXml: tm ? tm.createNewInXml : !(m?.matchedMasterItemId),
        stockGroupParent: tm?.matchedCandidate?.parentGroup || "Check",
        hsnChangedFromMaster: Boolean(tm?.hsnChangedFromMaster),
        tallyMatchNote: tm?.reason || "Ready for XML / Sheet 2 export",
        tallySuggestions: tm?.alternatives || [],
      };
    });
    setRows(mappedRows);
    setWorkflowTab("missing");
  }

  async function handleBundleUpload(fileList: FileList | null) {
    const files = Array.from(fileList || []).filter((f) => f.size > 0);
    if (files.length === 0) return;
    setBusy(true);
    notifyErr(null);
    try {
      const fd = new FormData();
      if (!publicMode && tenantId) fd.set("tenantId", tenantId);
      if (!publicMode && currentEntity?.id) fd.set("entityId", currentEntity.id);
      files.forEach((f) => fd.append("files", f));
      const endpoint = publicMode ? "/api/public/boe-eway-json" : "/api/accounting/container-import";
      const res = await fetch(endpoint, { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Container bundle parse failed");

      setUploadedFiles(files);
      setFilesSummary(json.filesSummary || []);
      setMissingSignals(json.missingSignals || []);
      const defaultMappings: SemanticItemMappingResult[] =
        (json.itemMappings as SemanticItemMappingResult[] | undefined) ||
        (json.draft?.lines || []).map((l: ContainerBundleDraft["lines"][number], idx: number) => ({
          rawItemName: (json.draft?.rawBoeDescriptions?.[idx] || l.itemName || "").trim(),
          strippedBaseName: l.itemName,
          hsnCode: l.hsnCode,
          unit: l.unit,
          matchedMasterItemId: null,
          matchedMasterItemName: l.itemName,
          matchedMasterUnit: l.unit,
          matchedMasterHsn: l.hsnCode,
          confidence: 100,
          method: "EXACT_CANONICAL",
          reviewStatus: "AUTO_LOCKED",
          reason: "Extracted from BOE/Invoice",
          alternatives: [],
        }));

      seedFromParsedBundle(
        json.draft as ContainerBundleDraft,
        defaultMappings,
        json.ewayJsonPayload as NicEwayBillPayload | undefined
      );
      notifyOk(
        `Extracted ${json.draft?.lines?.length || 0} item(s) — fill any highlighted missing transport/profile fields to download JSON ✓`
      );
    } catch (err) {
      notifyErr(err instanceof Error ? err.message : "Failed to parse BOE documents");
    } finally {
      setBusy(false);
    }
  }

  function handleMasterAutoMapSwitch(useAuto: boolean) {
    setMasterAutoMap(useAuto);
    setRows((prev) =>
      prev.map((r, idx) => {
        const m = itemMappings[idx];
        const raw = (draft?.rawBoeDescriptions?.[idx] || draft?.lines?.[idx]?.itemName || r.productDesc).trim();
        const autoName = (m?.matchedMasterItemName || raw).trim();
        return {
          ...r,
          productName: useAuto ? autoName : raw,
        };
      })
    );
  }

  function captureSnapshotJson(): string {
    return JSON.stringify({
      draft,
      itemMappings,
      rows,
      transType,
      shipSameAsReg,
      portCode,
      fromAddr1,
      fromAddr2,
      fromPlace,
      fromPincode,
      actualFromStateCode,
      supplierName,
      userGstin,
      consigneeName,
      regAddr1,
      regAddr2,
      regPlace,
      regPincode,
      toStateCode,
      consigneeAddr1,
      consigneeAddr2,
      consigneePlace,
      consigneePincode,
      actualToStateCode,
      transDistanceKm,
      transporterId,
      transporterName,
      vehicleNo,
      transDocNo,
      transDocDateIso,
    });
  }

  function restoreSnapshotJson(raw: string) {
    const s = JSON.parse(raw);
    if (s.draft !== undefined) setDraft(s.draft);
    if (s.itemMappings !== undefined) setItemMappings(s.itemMappings);
    if (s.rows !== undefined) setRows(s.rows);
    if (s.transType) setTransType(s.transType);
    if (typeof s.shipSameAsReg === "boolean") setShipSameAsReg(s.shipSameAsReg);
    if (s.portCode !== undefined) setPortCode(s.portCode);
    if (s.fromAddr1 !== undefined) setFromAddr1(s.fromAddr1);
    if (s.fromAddr2 !== undefined) setFromAddr2(s.fromAddr2);
    if (s.fromPlace !== undefined) setFromPlace(s.fromPlace);
    if (s.fromPincode !== undefined) setFromPincode(s.fromPincode);
    if (s.actualFromStateCode) setActualFromStateCode(s.actualFromStateCode);
    if (s.supplierName !== undefined) setSupplierName(s.supplierName);
    if (s.userGstin !== undefined) setUserGstin(s.userGstin);
    if (s.consigneeName !== undefined) setConsigneeName(s.consigneeName);
    if (s.regAddr1 !== undefined) setRegAddr1(s.regAddr1);
    if (s.regAddr2 !== undefined) setRegAddr2(s.regAddr2);
    if (s.regPlace !== undefined) setRegPlace(s.regPlace);
    if (s.regPincode !== undefined) setRegPincode(s.regPincode);
    if (s.toStateCode) setToStateCode(s.toStateCode);
    if (s.consigneeAddr1 !== undefined) setConsigneeAddr1(s.consigneeAddr1);
    if (s.consigneeAddr2 !== undefined) setConsigneeAddr2(s.consigneeAddr2);
    if (s.consigneePlace !== undefined) setConsigneePlace(s.consigneePlace);
    if (s.consigneePincode !== undefined) setConsigneePincode(s.consigneePincode);
    if (s.actualToStateCode) setActualToStateCode(s.actualToStateCode);
    if (s.transDistanceKm !== undefined) setTransDistanceKm(s.transDistanceKm);
    if (s.transporterId !== undefined) setTransporterId(s.transporterId);
    if (s.transporterName !== undefined) setTransporterName(s.transporterName);
    if (s.vehicleNo !== undefined) setVehicleNo(s.vehicleNo);
    if (s.transDocNo !== undefined) setTransDocNo(s.transDocNo);
    if (s.transDocDateIso !== undefined) setTransDocDateIso(s.transDocDateIso);
  }

  function pushEditSnapshot() {
    setHistoryPast((p) => [...p.slice(-14), captureSnapshotJson()]);
    setHistoryFuture([]);
  }

  function handleUndoEdit() {
    if (historyPast.length === 0) return;
    const prevRaw = historyPast[historyPast.length - 1];
    setHistoryFuture((f) => [...f, captureSnapshotJson()]);
    setHistoryPast((p) => p.slice(0, -1));
    restoreSnapshotJson(prevRaw);
    notifyOk("Reverted previous E-Way edit ✓");
  }

  function handleRedoEdit() {
    if (historyFuture.length === 0) return;
    const nextRaw = historyFuture[historyFuture.length - 1];
    setHistoryPast((p) => [...p, captureSnapshotJson()]);
    setHistoryFuture((f) => f.slice(0, -1));
    restoreSnapshotJson(nextRaw);
    notifyOk("Restored forward E-Way edit ✓");
  }

  function handleResetToExtractedDefaults() {
    if (!draft) return;
    pushEditSnapshot();
    seedFromParsedBundle(draft, itemMappings, lastSeedDefaultPayload ?? undefined);
    notifyOk("Restored clean extracted BOE values ✓");
  }

  function handleClearAllWorkspace() {
    pushEditSnapshot();
    setDraft(null);
    setRows([]);
    setFilesSummary([]);
    setMissingSignals([]);
    setUploadedFiles([]);
    setRoutePlaceInfo(null);
    notifyOk("Cleared BOE workspace — ready for fresh upload (zero server data kept) ✓");
  }

  function handleDownloadBoeSession() {
    const data = JSON.stringify({ schema: "EASYACCOUNT_BOE_SESSION_V1", state: JSON.parse(captureSnapshotJson()) }, null, 2);
    const blob = new Blob([data], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `BOE_WORK_SESSION_${(docNo || "DRAFT").replace(/[^A-Za-z0-9_-]/g, "_")}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    notifyOk("Downloaded work session locally (.json) — re-upload anytime to resume without storing on server ✓");
  }

  async function handleResumeBoeSession(fileList: FileList | null) {
    const f = fileList?.[0];
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text()) as { schema?: string; state?: unknown };
      if (parsed.schema !== "EASYACCOUNT_BOE_SESSION_V1" || !parsed.state) {
        throw new Error("Invalid BOE session JSON file.");
      }
      pushEditSnapshot();
      restoreSnapshotJson(JSON.stringify(parsed.state));
      notifyOk(`Resumed BOE work session from "${f.name}" ✓`);
    } catch (err) {
      notifyErr(err instanceof Error ? err.message : "Could not load session file");
    }
  }

  function handlePortPresetChange(nextPort: string) {
    pushEditSnapshot();
    const pk = nextPort.trim().toUpperCase();
    setPortCode(pk);
    if (pk === "NA") {
      setFromAddr1("");
      setFromAddr2("");
      setFromPlace("");
      setFromPincode("");
      setRoutePlaceInfo(null);
      notifyOk("Port set to N/A — enter your custom Dispatch From address, place & PIN cleanly ✓");
      return;
    }
    const meta = ICD_PORT_DIRECTORY[pk];
    if (meta) {
      setFromAddr1(meta.addr1);
      setFromPlace(meta.place);
      const nextPin = String(meta.pincode);
      setFromPincode(nextPin);
      setActualFromStateCode(meta.stateCode);
      const known =
        ICD_ROUTE_DISTANCE_KM[`${nextPin}->${consigneePincode}`] ||
        estimateLocalPinDistanceKm(nextPin, consigneePincode);
      if (known) setTransDistanceKm(String(known));
    }
  }

  function handleTransTypeChange(nextType: 1 | 2 | 3 | 4) {
    setTransType(nextType);
    if (nextType === 1 || nextType === 3) {
      setShipSameAsReg(true);
      setConsigneeAddr1(regAddr1);
      setConsigneeAddr2(regAddr2);
      setConsigneePlace(regPlace);
      setConsigneePincode(regPincode);
      const regSt = indianPincodeToState(regPincode);
      if (regSt) setActualToStateCode(regSt.stateCode);
    } else {
      setShipSameAsReg(false);
    }
  }

  function handleShipSameAsRegToggle(same: boolean) {
    setShipSameAsReg(same);
    if (same) {
      setConsigneeAddr1(regAddr1);
      setConsigneeAddr2(regAddr2);
      setConsigneePlace(regPlace);
      setConsigneePincode(regPincode);
      const regSt = indianPincodeToState(regPincode);
      setActualToStateCode(regSt?.stateCode || toStateCode);
      setTransType((prev) => (prev === 4 ? 3 : 1));
    } else {
      setTransType((prev) => (prev === 3 ? 4 : 2));
    }
  }

  function applyRegUpdate(patch: Partial<{ addr1: string; addr2: string; place: string; pincode: string }>) {
    const nextAddr1 = patch.addr1 !== undefined ? patch.addr1 : regAddr1;
    const nextAddr2 = patch.addr2 !== undefined ? patch.addr2 : regAddr2;
    const nextPin = patch.pincode !== undefined ? patch.pincode : regPincode;
    let nextPlace = patch.place !== undefined ? patch.place : regPlace;

    if (patch.pincode !== undefined && isValidIndianPincode(nextPin)) {
      const st = indianPincodeToState(nextPin);
      if (st && !/^[0-9]{2}[A-Z]{5}/.test(userGstin)) {
        setToStateCode(st.stateCode);
      }
      const hintCity = extractCityFromPinHint(nextPin);
      if (hintCity && (!regPlace || regPlace === "NEW DELHI" || regPlace === extractCityFromPinHint(regPincode))) {
        nextPlace = hintCity;
      }
    }

    if (patch.addr1 !== undefined) setRegAddr1(nextAddr1);
    if (patch.addr2 !== undefined) setRegAddr2(nextAddr2);
    if (patch.pincode !== undefined) setRegPincode(nextPin);
    if (patch.place !== undefined || nextPlace !== regPlace) setRegPlace(nextPlace);

    if (shipSameAsReg) {
      if (patch.addr1 !== undefined) setConsigneeAddr1(nextAddr1);
      if (patch.addr2 !== undefined) setConsigneeAddr2(nextAddr2);
      if (patch.pincode !== undefined) {
        setConsigneePincode(nextPin);
        const shipSt = indianPincodeToState(nextPin);
        if (shipSt) setActualToStateCode(shipSt.stateCode);
      }
      if (patch.place !== undefined || nextPlace !== regPlace) setConsigneePlace(nextPlace);
    }
  }

  function handleFromPincodeInput(raw: string) {
    const fp = raw.replace(/\D/g, "").slice(0, 6);
    setFromPincode(fp);
    if (isValidIndianPincode(fp)) {
      const st = indianPincodeToState(fp);
      if (st) setActualFromStateCode(st.stateCode);
      const hintCity = extractCityFromPinHint(fp);
      if (hintCity && (!fromPlace || fromPlace === extractCityFromPinHint(fromPincode))) {
        setFromPlace(hintCity);
      }
    }
  }

  function handleShipPincodeInput(raw: string) {
    const tp = raw.replace(/\D/g, "").slice(0, 6);
    setConsigneePincode(tp);
    if (shipSameAsReg) setRegPincode(tp);
    if (isValidIndianPincode(tp)) {
      const st = indianPincodeToState(tp);
      if (st) {
        setActualToStateCode(st.stateCode);
        if (shipSameAsReg && !/^[0-9]{2}[A-Z]{5}/.test(userGstin)) {
          setToStateCode(st.stateCode);
        }
        if (st.stateCode !== toStateCode && transType === 1 && !shipSameAsReg) {
          setTransType(2);
        }
      }
      const hintCity = extractCityFromPinHint(tp);
      if (hintCity && (!consigneePlace || consigneePlace === "NEW DELHI" || consigneePlace === extractCityFromPinHint(consigneePincode))) {
        setConsigneePlace(hintCity);
        if (shipSameAsReg) setRegPlace(hintCity);
      }
    }
  }

  async function handleCalcDistance(silent = false) {
    const fp = fromPincode.replace(/\D/g, "").slice(0, 6);
    const tp = consigneePincode.replace(/\D/g, "").slice(0, 6);
    if (!isValidIndianPincode(fp) || !isValidIndianPincode(tp)) {
      if (!silent) {
        notifyErr("Enter valid 6-digit Dispatch Port PIN and Ship-To Delivery PIN before calculating distance.");
      }
      return;
    }
    const knownDist = ICD_ROUTE_DISTANCE_KM[`${fp}->${tp}`];
    if (knownDist) {
      setTransDistanceKm(String(knownDist));
      setRoutePlaceInfo({
        fromPlace: fromPlace || extractCityFromPinHint(fp) || `PIN ${fp}`,
        toPlace: consigneePlace || extractCityFromPinHint(tp) || `PIN ${tp}`,
        source: "NIC VERIFIED ROUTE",
      });
      if (!silent) notifyOk(`Applied verified ICD route distance ${fp} → ${tp}: ${knownDist} km ✓`);
      return;
    }
    const instantEst = estimateLocalPinDistanceKm(fp, tp);
    if (instantEst && !silent) setTransDistanceKm(String(instantEst));
    setDistanceBusy(true);
    if (!silent) notifyErr(null);
    try {
      const res = await fetch(
        `/api/gst/distance?fromPincode=${encodeURIComponent(fp)}&toPincode=${encodeURIComponent(tp)}`,
        { cache: "no-store" }
      );
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Distance lookup failed");
      if (j.distanceKm > 0) {
        setTransDistanceKm(String(Math.round(j.distanceKm)));
        setRoutePlaceInfo({
          fromPlace: j.fromPlace || `PIN ${fp}`,
          toPlace: j.toPlace || `PIN ${tp}`,
          source: String(j.source || "OSRM_ROAD"),
        });
        if (j.fromStateCode) setActualFromStateCode(Number(j.fromStateCode));
        if (j.toStateCode) setActualToStateCode(Number(j.toStateCode));
        if (!silent) {
          notifyOk(
            `Updated road distance ${j.fromPlace || fp} → ${j.toPlace || tp}: ${Math.round(j.distanceKm)} km (Valid ${computeEwayValidityDays(Math.round(j.distanceKm))}d) ✓`
          );
        }
      }
    } catch (err) {
      if (instantEst) {
        setTransDistanceKm(String(instantEst));
      }
      if (!silent) notifyErr(err instanceof Error ? err.message : "Could not calculate PIN distance");
    } finally {
      setDistanceBusy(false);
    }
  }

  // Automatically derive Pin-to-Pin Road Distance asynchronously whenever Dispatch or Ship-To PIN changes
  useEffect(() => {
    if (!draft) return;
    const fp = fromPincode.replace(/\D/g, "").slice(0, 6);
    const tp = consigneePincode.replace(/\D/g, "").slice(0, 6);
    if (!isValidIndianPincode(fp) || !isValidIndianPincode(tp)) return;

    const known = ICD_ROUTE_DISTANCE_KM[`${fp}->${tp}`];
    const timer = setTimeout(() => {
      void handleCalcDistance(true);
    }, known ? 30 : 450);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromPincode, consigneePincode]);

  const combinedConsigneeAddress = useMemo(
    () => [consigneeAddr1, consigneeAddr2, consigneePlace, consigneePincode].filter(Boolean).join(", "),
    [consigneeAddr1, consigneeAddr2, consigneePlace, consigneePincode]
  );

  const ewayPayload: NicEwayBillPayload | null = useMemo(() => {
    if (!draft || rows.length === 0) return null;
    const effectiveDraft: ContainerBundleDraft = {
      ...draft,
      portCode,
      portHeaderAddress: fromAddr1,
      portPlace: fromPlace,
      fromPincode,
      toPincode: consigneePincode,
      boeOrShippingBillNo: docNo || draft.boeOrShippingBillNo,
      boeOrShippingBillDate: docDateIso || draft.boeOrShippingBillDate,
      partyName: supplierName || draft.partyName,
      consigneeGstin: userGstin,
      consigneeName,
      consigneeAddress: combinedConsigneeAddress,
      fineInr: Number(fineOthValue) || 0,
      distanceKm: Number(transDistanceKm) || draft.distanceKm,
      rawBoeDescriptions: rows.map((r) => r.productDesc),
    };
    return buildNicBoeEwayBillJson({
      draft: effectiveDraft,
      itemNamesAndDescs: rows.map((r) => ({
        productName: r.productName,
        productDesc: r.productDesc,
        hsnCode: r.hsnCode,
        quantity: r.quantity,
        qtyUnit: r.qtyUnit,
        taxableAmount: r.taxableAmount,
        igstRate: r.igstRate,
      })),
      transTypeOverride: transType,
      fromTrdNameOverride: supplierName,
      fromGstinOverride: fromGstin,
      fromAddr1Override: fromAddr1,
      fromAddr2Override: fromAddr2,
      fromPlaceOverride: fromPlace,
      fromPincodeOverride: fromPincode,
      fromStateCodeOverride: fromStateCode,
      actualFromStateCodeOverride: actualFromStateCode,
      userGstinOverride: userGstin,
      entityNameOverride: consigneeName,
      entityAddressOverride: combinedConsigneeAddress,
      entityAddr1Override: consigneeAddr1,
      entityAddr2Override: consigneeAddr2,
      entityPlaceOverride: consigneePlace,
      entityPincodeOverride: consigneePincode,
      toStateCodeOverride: toStateCode,
      actualToStateCodeOverride: actualToStateCode,
      transMode,
      transporterName,
      transporterId,
      transDocNo,
      transDocDate: transDocDateIso,
      vehicleNo,
      vehicleType,
      transDistanceKm: Number(transDistanceKm) || 169,
      preserveBoeIgstTotal: !taxManuallyEdited,
    });
  }, [
    draft,
    rows,
    portCode,
    transType,
    fromGstin,
    fromAddr1,
    fromAddr2,
    fromPlace,
    fromPincode,
    fromStateCode,
    actualFromStateCode,
    consigneePincode,
    docNo,
    docDateIso,
    supplierName,
    userGstin,
    consigneeName,
    combinedConsigneeAddress,
    consigneeAddr1,
    consigneeAddr2,
    consigneePlace,
    toStateCode,
    actualToStateCode,
    fineOthValue,
    transDistanceKm,
    transMode,
    transporterName,
    transporterId,
    transDocNo,
    transDocDateIso,
    vehicleNo,
    vehicleType,
    taxManuallyEdited,
  ]);

  const validation = useMemo(() => {
    if (!ewayPayload) return null;
    return validateNicBoeEwayJson(ewayPayload);
  }, [ewayPayload]);

  const jsonString = useMemo(() => {
    if (!ewayPayload) return "";
    return JSON.stringify(ewayPayload, null, 2);
  }, [ewayPayload]);

  // Identify exact fields absent from BOE / Packing List PDFs so the user can fill them in one tab
  const missingFieldsList = useMemo(() => {
    if (!draft) return [];
    const list: Array<{ key: string; label: string; severity: "REQUIRED" | "RECOMMENDED"; current: string }> = [];
    if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(userGstin)) {
      list.push({ key: "userGstin", label: "Purchaser / Importer GSTIN", severity: "REQUIRED", current: userGstin });
    }
    if (!consigneeName.trim()) {
      list.push({ key: "consigneeName", label: "Purchaser Trade Name", severity: "REQUIRED", current: consigneeName });
    }
    if (!/^\d{6}$/.test(consigneePincode)) {
      list.push({ key: "consigneePincode", label: "Purchaser Delivery PIN Code", severity: "REQUIRED", current: consigneePincode });
    }
    if (!docNo.trim()) {
      list.push({ key: "docNo", label: "BOE Document No.", severity: "REQUIRED", current: docNo });
    }
    if (!transporterId.trim() && !vehicleNo.trim()) {
      list.push({
        key: "transport",
        label: "Transporter GSTIN / Vehicle No. (Not inside BOE/PL PDF)",
        severity: "RECOMMENDED",
        current: "",
      });
    }
    if (!transDistanceKm.trim() || Number(transDistanceKm) <= 0) {
      list.push({ key: "distance", label: "Road Distance (km)", severity: "REQUIRED", current: transDistanceKm });
    }
    return list;
  }, [draft, userGstin, consigneeName, consigneePincode, docNo, transporterId, vehicleNo, transDistanceKm]);

  function handleDownloadJson() {
    if (!jsonString) return;
    const blob = new Blob([jsonString], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeBoE = (docNo || "BOE").replace(/[^A-Za-z0-9_-]/g, "_");
    a.href = url;
    a.download = `EWAY_BILL_${safeBoE}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    notifyOk(`Downloaded EWAY_BILL_${safeBoE}.json (NIC v1.0.0621 Ready for E-Way Portal Upload) ✓`);
  }

  async function handleCopyJson() {
    if (!jsonString) return;
    await navigator.clipboard.writeText(jsonString);
    notifyOk("Copied NIC E-Way Bill JSON to clipboard ✓");
  }

  function applyMasterMatchToCurrentRows(catalog: TallyMasterStockCandidate[]) {
    if (rows.length === 0 || catalog.length === 0) return 0;
    const results = matchBoeLinesToTallyMaster(
      rows.map((r) => ({
        itemName: r.productDesc || r.productName,
        hsnCode: r.hsnCode,
        unit: r.qtyUnit,
      })),
      catalog
    );
    let reusedCount = 0;
    setRows((prev) =>
      prev.map((r, idx) => {
        const res = results[idx];
        if (!res) return r;
        if (!res.createNewInXml) reusedCount++;
        return {
          ...r,
          productName: !res.createNewInXml && res.matchedName ? res.matchedName : r.productName,
          matchedMasterId: res.matchedCandidate?.id || r.matchedMasterId,
          confidence: res.confidence,
          method: res.matchType,
          createNewInXml: res.createNewInXml,
          stockGroupParent: res.matchedCandidate?.parentGroup || r.stockGroupParent,
          hsnChangedFromMaster: res.hsnChangedFromMaster,
          tallyMatchNote: res.reason,
          tallySuggestions: res.alternatives,
        };
      })
    );
    return reusedCount;
  }

  async function handleTallyMasterFileUpload(fileList: FileList | null) {
    const f = fileList?.[0];
    if (!f) return;
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const decoded = decodeUploadedTextBytes(bytes);
      const report = parseTallyMasterUploadText(decoded);
      if (report.items.length === 0) {
        throw new Error(`No named Tally Stock Items could be parsed from "${f.name}".`);
      }
      setUploadedMasterItems(report.items);
      setTallyMasterReport(report);
      if (typeof window !== "undefined") {
        try {
          const compact = report.items.map((it) => [
            it.name,
            it.parentGroup,
            it.baseUnit,
            it.additionalUnit,
            it.hsnCode,
            it.gstRate,
          ]);
          const serialized = JSON.stringify(compact);
          if (serialized.length < 3_500_000) {
            window.localStorage.setItem(PUBLIC_TALLY_MASTER_STORAGE_KEY, serialized);
          }
        } catch {
          // Local cache is optional; ignore storage quota limits cleanly
        }
      }
      const matched = applyMasterMatchToCurrentRows(report.items);
      notifyOk(
        `Loaded ${report.validNamedItems.toLocaleString("en-IN")} Tally Master Stock Items (${report.format}) — Reused ${matched}/${rows.length} existing items ✓`
      );
    } catch (err) {
      notifyErr(err instanceof Error ? err.message : "Failed to parse Tally Master file");
    }
  }

  function handleClearLocalTallyMaster() {
    setUploadedMasterItems([]);
    setTallyMasterReport(null);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.removeItem(PUBLIC_TALLY_MASTER_STORAGE_KEY);
      } catch {}
    }
    notifyOk("Cleared uploaded Tally Stock Master from browser memory ✓");
  }

  function handleDownloadTallyWorkbookXlsx() {
    if (rows.length === 0) return;
    const exRate = Number(exchangeRateStr || draft?.exchangeRate || 1) || 1;
    const totalFx =
      draft?.totalForex && draft.totalForex > 0
        ? draft.totalForex
        : rows.reduce((s, r) => s + Number(r.amountForex || 0), 0);
    const xlsxBytes = buildTallyImportWorkbookXlsx({
      docNo: docNo || invoiceNo || "BOE",
      invoiceNo: invoiceNo || docNo || "INV",
      docDateIso: docDateIso || new Date().toISOString().slice(0, 10),
      partyName: supplierName || draft?.partyName || "Overseas Supplier",
      portCode,
      dispatchAddress: [fromAddr1, fromPlace, fromPincode].filter(Boolean).join(", "),
      consigneeName,
      consigneeGstin: userGstin,
      consigneePincode,
      currencyCode,
      exchangeRate: exRate,
      totalForex: totalFx,
      godownName,
      transDistanceKm: Number(transDistanceKm) || 0,
      transporterName,
      vehicleNo,
      rows: rows.map((r) => ({
        itemNo: r.itemNo,
        productName: r.productName,
        productDesc: r.productDesc,
        hsnCode: r.hsnCode,
        quantity: r.quantity,
        qtyUnit: r.qtyUnit,
        altQty: r.altQty,
        altUnit: r.altUnit,
        currencyCode,
        exchangeRate: exRate,
        rateForex: r.rateForex,
        amountForex: r.amountForex,
        basicAmountInr: r.basicAmountInr,
        assessableValueInr: r.assessableValueInr,
        bcdAmountInr: r.bcdAmountInr,
        swsAmountInr: r.swsAmountInr,
        caidcAmountInr: r.caidcAmountInr,
        otherCustomDutyInr: r.otherCustomDutyInr,
        taxableAmount: r.taxableAmount,
        igstRate: r.igstRate,
        godownName: r.godownName || godownName,
      })),
    });
    const copyBytes = new Uint8Array(xlsxBytes.byteLength);
    copyBytes.set(xlsxBytes);
    const blob = new Blob([copyBytes.buffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeBoE = (docNo || invoiceNo || "BOE").replace(/[^A-Za-z0-9_-]/g, "_");
    a.href = url;
    a.download = `TALLY_V1_SHEET2_${safeBoE}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    notifyOk(
      `Downloaded TALLY_V1_SHEET2_${safeBoE}.xlsx (Sheet1 Summary + Sheet2 Exact 24-Column Format) ✓`
    );
  }

  function handleDownloadTallyXml() {
    if (rows.length === 0) return;
    const exRate = Number(exchangeRateStr || draft?.exchangeRate || 1) || 1;
    const xmlStr = buildTallyImportPurchaseXml({
      companyName: consigneeName || currentEntity?.name || "",
      voucherTypeName: "Purchase",
      voucherDateIso: docDateIso || new Date().toISOString().slice(0, 10),
      invoiceNo: invoiceNo || docNo || "INV",
      boeNo: docNo || "",
      boeDateIso: docDateIso,
      portCode: portCode !== "NA" ? portCode : "",
      partyName: supplierName || draft?.partyName || "Overseas Supplier",
      supplierCountry: draft?.countryOfOrigin || "China",
      buyerName: consigneeName || currentEntity?.name || "Importer",
      buyerGstin: userGstin,
      buyerAddress1: regAddr1,
      buyerAddress2: regAddr2,
      buyerStateName: indianPincodeToState(consigneePincode)?.stateName || "Delhi",
      buyerPincode: consigneePincode,
      currencyCode,
      exchangeRate: exRate,
      purchaseLedgerName,
      bcdLedgerName,
      swsLedgerName,
      dutyPayableLedgerName,
      narration: `Import Purchase BOE ${docNo} | Inv ${invoiceNo || docNo} | ${currencyCode} @ ${exRate}`,
      lines: rows.map((r) => ({
        productName: r.productName,
        productDesc: r.productDesc,
        hsnCode: r.hsnCode,
        quantity: r.quantity,
        qtyUnit: r.qtyUnit,
        altQty: r.altQty,
        altUnit: r.altUnit,
        rateForex: r.rateForex,
        amountForex: r.amountForex,
        basicAmountInr: r.basicAmountInr || r.assessableValueInr,
        assessableValueInr: r.assessableValueInr,
        bcdAmountInr: r.bcdAmountInr,
        swsAmountInr: r.swsAmountInr,
        caidcAmountInr: r.caidcAmountInr,
        otherCustomDutyInr: r.otherCustomDutyInr,
        taxableAmount: r.taxableAmount,
        igstRate: r.igstRate,
        godownName: r.godownName || godownName,
        createNewStockItem: r.createNewInXml,
        stockGroupParent: r.stockGroupParent || "Check",
      })),
    });
    const blob = new Blob([xmlStr], { type: "application/xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeBoE = (docNo || invoiceNo || "BOE").replace(/[^A-Za-z0-9_-]/g, "_");
    a.href = url;
    a.download = `TALLY_IMPORT_PURCHASE_${safeBoE}.xml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    const newCount = new Set(
      rows.filter((r) => r.createNewInXml).map((r) => r.productName.trim().toUpperCase())
    ).size;
    const reusedCount = rows.filter((r) => !r.createNewInXml).length;
    notifyOk(
      `Downloaded TALLY_IMPORT_PURCHASE_${safeBoE}.xml (${reusedCount} existing items reused, ${newCount} new <STOCKITEM> added) ✓`
    );
  }

  function handleDownloadCalcCsv() {
    if (rows.length === 0) return;
    const esc = (v: string | number) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const headers = [
      "Item No",
      "Product Name (Master Books)",
      "Product Desc (BOE GST Text)",
      "HSN Code",
      "Qty",
      "Unit",
      "Assessable Value (INR)",
      "BCD %",
      "BCD Amount (INR)",
      "SWS Amount (INR)",
      "CAIDC / Addl Duty (INR)",
      "Taxable Value (AV+BCD+SWS+Addl)",
      "IGST %",
      "Calculated IGST (Taxable * Rate%)",
    ];
    let sumAv = 0, sumBcd = 0, sumSws = 0, sumCaidc = 0, sumTax = 0, sumIgst = 0;
    const csvRows = [headers.map(esc).join(",")];
    for (const r of rows) {
      const calcIgst = Number(((r.taxableAmount * r.igstRate) / 100).toFixed(2));
      sumAv += r.assessableValueInr;
      sumBcd += r.bcdAmountInr;
      sumSws += r.swsAmountInr;
      sumCaidc += r.caidcAmountInr + r.otherCustomDutyInr;
      sumTax += r.taxableAmount;
      sumIgst += calcIgst;
      csvRows.push(
        [
          r.itemNo,
          r.productName,
          r.productDesc,
          r.hsnCode,
          r.quantity,
          r.qtyUnit,
          r.assessableValueInr.toFixed(2),
          r.bcdRate,
          r.bcdAmountInr.toFixed(2),
          r.swsAmountInr.toFixed(2),
          (r.caidcAmountInr + r.otherCustomDutyInr).toFixed(2),
          r.taxableAmount.toFixed(2),
          r.igstRate,
          calcIgst.toFixed(2),
        ]
          .map(esc)
          .join(",")
      );
    }
    csvRows.push(
      [
        "TOTAL",
        "",
        "",
        "",
        "",
        "",
        sumAv.toFixed(2),
        "",
        sumBcd.toFixed(2),
        sumSws.toFixed(2),
        sumCaidc.toFixed(2),
        sumTax.toFixed(2),
        "",
        sumIgst.toFixed(2),
      ]
        .map(esc)
        .join(",")
    );
    const blob = new Blob(["\uFEFF" + csvRows.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeBoE = (docNo || "BOE").replace(/[^A-Za-z0-9_-]/g, "_");
    a.href = url;
    a.download = `BOE_TAX_CALC_SHEET_${safeBoE}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    notifyOk(`Downloaded BOE_TAX_CALC_SHEET_${safeBoE}.csv (Excel Verification Sheet) ✓`);
  }

  function handleSendToPurchaseStudio() {
    if (!draft || !onOpenCreatePurchaseWithBundle) return;
    const enrichedDraft: ContainerBundleDraft = {
      ...draft,
      portCode,
      portHeaderAddress: fromAddr1,
      portPlace: fromPlace,
      fromPincode,
      toPincode: consigneePincode,
      boeOrShippingBillNo: docNo || draft.boeOrShippingBillNo,
      boeOrShippingBillDate: docDateIso || draft.boeOrShippingBillDate,
      partyName: supplierName || draft.partyName,
      consigneeGstin: userGstin,
      consigneeName,
      consigneeAddress: combinedConsigneeAddress,
      fineInr: Number(fineOthValue) || 0,
      distanceKm: Number(transDistanceKm) || draft.distanceKm,
      rawBoeDescriptions: rows.map((r) => r.productDesc),
    };
    const syncedMappings: SemanticItemMappingResult[] = rows.map((r, idx) => {
      const orig = itemMappings[idx];
      return {
        rawItemName: r.productDesc,
        strippedBaseName: r.productName,
        hsnCode: r.hsnCode,
        unit: r.qtyUnit,
        matchedMasterItemId: r.matchedMasterId,
        matchedMasterItemName: r.productName,
        matchedMasterUnit: orig?.matchedMasterUnit || r.qtyUnit,
        matchedMasterHsn: orig?.matchedMasterHsn || r.hsnCode,
        confidence: orig?.confidence ?? 95,
        method: orig?.method || "EXACT_CANONICAL",
        reviewStatus: orig?.reviewStatus || "AUTO_LOCKED",
        reason: `From Utilities BOE JSON (${r.productName} / GST Desc preserved)`,
        alternatives: orig?.alternatives || [],
      };
    });
    onOpenCreatePurchaseWithBundle({
      draft: enrichedDraft,
      itemMappings: syncedMappings,
      files: uploadedFiles,
      masterAutoMap,
    });
  }

  const activeBill = ewayPayload?.billLists?.[0] ?? null;

  return (
    <div className="space-y-4">
      {/* Utilities Hub Banner */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-11 w-11 rounded-xl bg-[#4c3cce] text-white flex items-center justify-center shrink-0 shadow-sm">
            <Wrench className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-slate-900">
                {publicMode ? "Free Public Utility — Make Your JSON (Bill of Entry)" : "Accountant Utilities Workspace"}
              </h2>
              <span className="rounded-full bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                {publicMode ? "NO LOGIN REQUIRED • NIC v1.0.0621" : "UTILITIES HUB"}
              </span>
            </div>
            <p className="text-xs text-slate-600 mt-0.5">
              Upload BOE PDF + Commercial Invoice PDF + Packing List PDF → auto-process Purchaser &amp; Seller profiles, fill any missing transport details in one tab, and download portal-ready{" "}
              <code className="font-mono bg-slate-100 px-1 rounded">EWAY_BILL.json (v1.0.0621)</code>.
            </p>
          </div>
        </div>
        {!publicMode && entities.length > 0 && onSelectEntityId && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={currentEntity?.id || ""}
              onChange={(e) => onSelectEntityId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800"
            >
              {entities.map((ent) => (
                <option key={ent.id} value={ent.id}>
                  {ent.name} {ent.gstin ? `(${ent.gstin})` : ""}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {/* Inline Status / Error Feedback when used standalone on Homepage */}
      {publicMode && localStatus && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-900">
          {localStatus}
        </div>
      )}
      {publicMode && localError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-900">
          {localError}
        </div>
      )}

      {/* Tool Selector Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTool("boe_eway_json")}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition shadow-sm ${
              activeTool === "boe_eway_json"
                ? "bg-[#4c3cce] text-white"
                : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            }`}
          >
            <FileJson className="h-4 w-4" />
            1. Make Your JSON (For Bill of Entry → E-Way Bill)
          </button>
          <button
            type="button"
            onClick={() => setActiveTool("tds_working")}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition shadow-sm ${
              activeTool === "tds_working"
                ? "bg-emerald-600 text-white"
                : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            }`}
          >
            <Landmark className="h-4 w-4" />
            2. TDS Working (Challan 281, CSI &amp; FVU/RPU)
          </button>
        </div>

        {activeTool === "boe_eway_json" && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              disabled={historyPast.length === 0}
              onClick={handleUndoEdit}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <Undo2 className="h-3.5 w-3.5" /> Undo
            </button>
            <button
              type="button"
              disabled={historyFuture.length === 0}
              onClick={handleRedoEdit}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <Redo2 className="h-3.5 w-3.5" /> Redo
            </button>
            {draft && (
              <>
                <button
                  type="button"
                  onClick={handleResetToExtractedDefaults}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 font-bold text-[#4c3cce] hover:bg-indigo-100"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Restore BOE
                </button>
                <button
                  type="button"
                  onClick={handleDownloadBoeSession}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 font-bold text-emerald-800 hover:bg-emerald-100"
                  title="Download your edits locally without storing on server"
                >
                  <Save className="h-3.5 w-3.5" /> Save Work
                </button>
              </>
            )}
            <input
              ref={sessionUploadRef}
              type="file"
              accept=".json"
              onChange={(e) => void handleResumeBoeSession(e.target.files)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => sessionUploadRef.current?.click()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
            >
              <FolderOpen className="h-3.5 w-3.5" /> Resume
            </button>
            {draft && (
              <button
                type="button"
                onClick={handleClearAllWorkspace}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 font-bold text-rose-700 hover:bg-rose-100"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Clear All
              </button>
            )}
          </div>
        )}
      </div>

      {activeTool === "boe_eway_json" && (
        <div className="space-y-4">
          {/* Upload Zone */}
          <div className="bg-white border-2 border-dashed border-indigo-300 rounded-2xl p-5 text-center space-y-3 bg-gradient-to-br from-indigo-50/40 via-white to-slate-50/40">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".pdf,.xlsx,.xlsm,.xls,.csv,.json"
              onChange={(e) => void handleBundleUpload(e.target.files)}
              className="hidden"
            />
            <div className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-100 text-[#4c3cce]">
              {busy ? <RefreshCw className="h-5 w-5 animate-spin" /> : <Upload className="h-5 w-5" />}
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Upload BOE PDF + Commercial Invoice PDF + Packing List PDF
              </h3>
              <p className="text-xs text-slate-600 max-w-2xl mx-auto mt-1">
                Extracts Assessable Value + BCD + SWS, IGST, HSN, Qty/UQC, Seller &amp; Purchaser Profiles — keeping{" "}
                <strong>productName</strong> separate from <strong>Exact BOE / GST Description (productDesc)</strong>.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-xl bg-[#4c3cce] px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-[#3f31b8] disabled:opacity-60"
              >
                <FileSpreadsheet className="h-4 w-4" />
                {busy ? "Extracting & Building NIC JSON..." : "Choose BOE + Invoice + Packing List Files"}
              </button>
              <input
                ref={tallyMasterInputRef}
                type="file"
                accept=".csv,.txt,.tsv,.xml"
                className="hidden"
                onChange={(e) => {
                  void handleTallyMasterFileUpload(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => tallyMasterInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-violet-300 bg-violet-50 px-3.5 py-2.5 text-xs font-bold text-violet-900 hover:bg-violet-100"
              >
                <Database className="h-4 w-4" />
                {effectiveTallyMaster.length > 0
                  ? `Tally Master (${effectiveTallyMaster.length.toLocaleString("en-IN")})`
                  : "Upload Tally Master (.csv/.txt/.xml)"}
              </button>
              {draft && activeBill && (
                <>
                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700"
                  >
                    <Download className="h-4 w-4" />
                    Download EWAY_BILL.json
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadTallyWorkbookXlsx}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-teal-300 bg-teal-50 px-3.5 py-2.5 text-xs font-bold text-teal-900 hover:bg-teal-100"
                  >
                    <FileSpreadsheet className="h-4 w-4" />
                    Tally Sheet2 (.xlsx)
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadTallyXml}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-violet-700 px-3.5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-violet-800"
                  >
                    <FileCode2 className="h-4 w-4" />
                    Download Tally XML
                  </button>
                </>
              )}
              {draft && !publicMode && onOpenCreatePurchaseWithBundle && (
                <button
                  type="button"
                  onClick={handleSendToPurchaseStudio}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-300 bg-indigo-50 px-4 py-2.5 text-xs font-bold text-[#4c3cce] hover:bg-indigo-100"
                >
                  Create Purchase Entry <ArrowRight className="h-4 w-4" />
                </button>
              )}
            </div>

            {filesSummary.length > 0 && (
              <div className="pt-2 grid grid-cols-1 sm:grid-cols-3 gap-2 text-left max-w-4xl mx-auto">
                {filesSummary.map((f, i) => (
                  <div key={i} className="rounded-lg border border-slate-200 bg-white p-2 text-[11px]">
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-bold text-slate-900 truncate">{f.fileName}</span>
                      <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-mono font-bold text-[#4c3cce]">
                        {f.role}
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-slate-600 mt-0.5">{f.summary}</div>
                  </div>
                ))}
              </div>
            )}

            {missingSignals.length > 0 && (
              <div className="text-xs text-amber-800 font-medium">{missingSignals.join(" • ")}</div>
            )}
          </div>

          {draft && activeBill && (
            <>
              {/* Top Customs & E-Way Formula KPIs */}
              <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
                <div className="bg-white border border-slate-200 rounded-xl p-3">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Taxable (AV + BCD + SWS)</div>
                  <div className="text-base font-bold text-slate-900 font-mono">₹{fmtInr(activeBill.totalValue)}</div>
                  <div className="text-[10px] text-slate-500">
                    AV ₹{fmtInr(draft.totalAssessableInr)} • BCD ₹{fmtInr(draft.bcdInr || 0)} • SWS ₹{fmtInr(draft.swsInr || 0)}
                  </div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-3">
                  <div className="text-[10px] font-bold uppercase text-slate-500">IGST Value (Customs)</div>
                  <div className="text-base font-bold text-[#4c3cce] font-mono">₹{fmtInr(activeBill.igstValue)}</div>
                  <div className="text-[10px] text-slate-500">CGST ₹0 • SGST ₹0 (Import)</div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-3">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Other / Fine (OthValue)</div>
                  <div className="text-base font-bold text-amber-700 font-mono">₹{fmtInr(activeBill.OthValue)}</div>
                  <div className="text-[10px] text-slate-500">BOE Fine / Penalty / Interest</div>
                </div>
                <div className="bg-white border border-emerald-200 bg-emerald-50/40 rounded-xl p-3">
                  <div className="text-[10px] font-bold uppercase text-emerald-700">Total Inv Value (EWB)</div>
                  <div className="text-base font-bold text-emerald-950 font-mono">₹{fmtInr(activeBill.totInvValue)}</div>
                  <div className="text-[10px] text-emerald-800">Main HSN: {activeBill.mainHsnCode}</div>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-3 flex flex-col justify-between">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Master Name Mode</div>
                  <div className="inline-flex rounded-lg border border-slate-300 bg-slate-50 p-0.5 text-[10px] font-bold mt-1">
                    <button
                      type="button"
                      onClick={() => handleMasterAutoMapSwitch(true)}
                      className={`flex-1 rounded-md px-2 py-1 ${
                        masterAutoMap ? "bg-[#4c3cce] text-white" : "text-slate-600"
                      }`}
                    >
                      Auto-Map
                    </button>
                    <button
                      type="button"
                      onClick={() => handleMasterAutoMapSwitch(false)}
                      className={`flex-1 rounded-md px-2 py-1 ${
                        !masterAutoMap ? "bg-amber-600 text-white" : "text-slate-600"
                      }`}
                    >
                      Manual
                    </button>
                  </div>
                </div>
              </div>

              {/* Guided 4-Step Tabs for Missing BOE/PL Info -> Profiles -> Items -> Download */}
              <div className="flex flex-wrap items-center gap-2 bg-slate-100 p-1.5 rounded-xl border border-slate-200">
                <button
                  type="button"
                  onClick={() => setWorkflowTab("missing")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    workflowTab === "missing" ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <AlertTriangle className={`h-3.5 w-3.5 ${missingFieldsList.length > 0 ? "text-amber-600" : "text-emerald-600"}`} />
                  1. Missing Info (Not in BOE/PL)
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                      missingFieldsList.length > 0 ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"
                    }`}
                  >
                    {missingFieldsList.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setWorkflowTab("profiles")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    workflowTab === "profiles" ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <UserCheck className="h-3.5 w-3.5" />
                  2. Purchaser &amp; Seller Profiles
                </button>
                <button
                  type="button"
                  onClick={() => setWorkflowTab("items")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    workflowTab === "items" ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  3. Items ({rows.length}) — Name vs Desc
                </button>
                <button
                  type="button"
                  onClick={() => setWorkflowTab("json")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    workflowTab === "json" ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <ClipboardCheck className="h-3.5 w-3.5" />
                  4. Validate &amp; Download JSON
                </button>
              </div>

              {/* TAB 1: Dedicated Missing Info (Transporter / Vehicle / Missing Profile Fields not in BOE/PL) */}
              {workflowTab === "missing" && (
                <div className="bg-white border border-amber-200 rounded-2xl p-5 space-y-4 shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-100 pb-3">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Missing &amp; Extra E-Way Fields (Absent in BOE / Packing List PDF)
                      </h3>
                      <p className="text-xs text-slate-600">
                        BOE &amp; Packing List PDFs do not contain Indian Transporter ID, Vehicle No., Road Distance, or custom Importer delivery fields. Fill them once here and download your complete E-Way Bill JSON immediately.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={savePublicProfileToBrowser}
                      className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-[11px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                    >
                      Save Purchaser / Transport Default
                    </button>
                  </div>

                  {missingFieldsList.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {missingFieldsList.map((mf) => (
                        <span
                          key={mf.key}
                          className={`rounded-full px-2.5 py-1 text-[11px] font-semibold border ${
                            mf.severity === "REQUIRED"
                              ? "border-rose-200 bg-rose-50 text-rose-800"
                              : "border-amber-200 bg-amber-50 text-amber-800"
                          }`}
                        >
                          {mf.severity === "REQUIRED" ? "Required:" : "Recommended:"} {mf.label}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                    <label className="space-y-1">
                      <span className="font-bold text-slate-700 flex items-center justify-between">
                        <span>Purchaser / Importer GSTIN*</span>
                        <span className="text-[10px] font-mono text-[#4c3cce]">
                          Bill State: {String(toStateCode).padStart(2, "0")}
                        </span>
                      </span>
                      <input
                        value={userGstin}
                        placeholder="e.g. 07DPMPK5946D1ZM"
                        onChange={(e) => {
                          const g = e.target.value.toUpperCase();
                          setUserGstin(g);
                          const gstSt = Number(g.slice(0, 2));
                          if (/^[0-9]{2}/.test(g) && gstSt >= 1 && gstSt <= 38) {
                            setToStateCode(gstSt);
                          }
                        }}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono font-bold uppercase"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-bold text-slate-700">Purchaser Trade Name (toTrdName)*</span>
                      <input
                        value={consigneeName}
                        placeholder="e.g. UTRAKSHI OVERSEAS INC"
                        onChange={(e) => setConsigneeName(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-bold text-slate-700 flex items-center justify-between">
                        <span>Ship-To Delivery PIN (toPincode)*</span>
                        <span className="text-[10px] font-mono text-emerald-700">
                          Ship State: {String(actualToStateCode).padStart(2, "0")} (
                          {indianPincodeToState(consigneePincode)?.stateName || "Auto"})
                        </span>
                      </span>
                      <input
                        value={consigneePincode}
                        placeholder="e.g. 110042"
                        maxLength={6}
                        onChange={(e) => handleShipPincodeInput(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono font-bold"
                      />
                    </label>

                    <label className="space-y-1">
                      <span className="font-bold text-slate-700 flex items-center justify-between">
                        <span>Transporter GSTIN / ID</span>
                        <button
                          type="button"
                          onClick={() => {
                            const preset = KNOWN_BOE_TRANSPORTERS[0];
                            setTransporterName(preset.name);
                            setTransporterId(preset.gstin);
                          }}
                          className="text-[10px] font-bold text-[#4c3cce] hover:underline"
                        >
                          Use AAYU LOGISTICS
                        </button>
                      </span>
                      <input
                        value={transporterId}
                        placeholder="e.g. 06AAOCA6667J1Z4"
                        onChange={(e) => setTransporterId(e.target.value.toUpperCase())}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-bold text-slate-700">Transporter Name</span>
                      <input
                        value={transporterName}
                        placeholder="e.g. AAYU LOGISTICS PRIVATE LIMITED"
                        onChange={(e) => setTransporterName(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1">
                        <span className="font-bold text-slate-700">Vehicle No.</span>
                        <input
                          value={vehicleNo}
                          placeholder="e.g. DL1GC1234"
                          onChange={(e) => setVehicleNo(e.target.value.toUpperCase())}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="font-bold text-slate-700 flex items-center justify-between">
                          <span>Dist (km) • {computeEwayValidityDays(Number(transDistanceKm) || 169, vehicleType === "O")}d Valid</span>
                          <button
                            type="button"
                            disabled={distanceBusy}
                            onClick={() => void handleCalcDistance(false)}
                            className="text-[10px] text-[#4c3cce] hover:underline"
                          >
                            {distanceBusy ? "..." : "Auto"}
                          </button>
                        </span>
                        <input
                          type="number"
                          value={transDistanceKm}
                          onChange={(e) => setTransDistanceKm(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono font-bold"
                        />
                      </label>
                    </div>

                    <label className="space-y-1">
                      <span className="font-bold text-slate-700">Transport Mode &amp; Vehicle Type</span>
                      <div className="flex gap-2">
                        <select
                          value={transMode}
                          onChange={(e) => setTransMode(Number(e.target.value))}
                          className="flex-1 rounded-lg border border-slate-300 px-2.5 py-2 font-semibold"
                        >
                          <option value={1}>1 - Road</option>
                          <option value={2}>2 - Rail</option>
                          <option value={3}>3 - Air</option>
                          <option value={4}>4 - Ship</option>
                        </select>
                        <select
                          value={vehicleType}
                          onChange={(e) => setVehicleType(e.target.value as "R" | "O")}
                          className="rounded-lg border border-slate-300 px-2.5 py-2 font-semibold"
                        >
                          <option value="R">R - Regular</option>
                          <option value="O">O - ODC</option>
                        </select>
                      </div>
                    </label>
                    <label className="space-y-1">
                      <span className="font-bold text-slate-700">Trans Doc / LR / GR No.</span>
                      <input
                        value={transDocNo}
                        placeholder="Default 0"
                        onChange={(e) => setTransDocNo(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-bold text-slate-700">Trans Doc Date</span>
                      <input
                        type="date"
                        value={transDocDateIso}
                        onChange={(e) => setTransDocDateIso(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                    <button
                      type="button"
                      onClick={() => setWorkflowTab("profiles")}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Review Purchaser &amp; Seller Addresses →
                    </button>
                    <button
                      type="button"
                      onClick={() => setWorkflowTab("items")}
                      className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-[#4c3cce] hover:bg-indigo-100"
                    >
                      Review {rows.length} Items (Name vs Desc) →
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadJson}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-4 py-2 text-xs font-bold text-white hover:bg-[#3f31b8]"
                    >
                      <Download className="h-4 w-4" />
                      Download EWAY_BILL.json Now
                    </button>
                  </div>
                </div>
              )}

              {/* TAB 2: NIC E-Way Portal Style 4-Section Transaction Type, Registered Profile, Ship To & Dispatch From */}
              {workflowTab === "profiles" && (
                <div className="space-y-4">
                  {/* NIC Transaction Type Banner */}
                  <div className="bg-white border border-indigo-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="space-y-0.5">
                      <div className="font-bold text-slate-900">
                        NIC E-Way Bill Transaction Type (Auto-Sync Dispatch From / Ship To / Combine)
                      </div>
                      <div className="text-[11px] text-slate-600">
                        Route: Dispatch PIN <strong className="font-mono">{fromPincode}</strong> ({indianPincodeToState(fromPincode)?.stateName || "Port"}) →
                        Delivery PIN <strong className="font-mono">{consigneePincode || "—"}</strong> ({indianPincodeToState(consigneePincode)?.stateName || "—"}) •{" "}
                        <strong className="text-[#4c3cce]">{transDistanceKm} km</strong> ({computeEwayValidityDays(Number(transDistanceKm) || 169, vehicleType === "O")}d Valid)
                      </div>
                    </div>
                    <select
                      value={transType}
                      onChange={(e) => handleTransTypeChange(Number(e.target.value) as 1 | 2 | 3 | 4)}
                      className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 font-bold text-[#4c3cce]"
                    >
                      <option value={1}>1 - Regular (Registered = Ship To)</option>
                      <option value={2}>2 - Bill To - Ship To (Separate Delivery Address)</option>
                      <option value={3}>3 - Bill From - Dispatch From (Port / Warehouse)</option>
                      <option value={4}>4 - Combination of 2 &amp; 3 (Combine Both)</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                    {/* Column 1: Bill From (Foreign Seller) + Dispatch From (Customs Port / Godown) */}
                    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5 text-xs">
                      <div className="font-bold text-slate-900 flex items-center justify-between border-b border-slate-100 pb-1.5">
                        <span className="inline-flex items-center gap-1.5">
                          <MapPin className="h-4 w-4 text-[#4c3cce]" />
                          Bill From &amp; Dispatch From (Origin)
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-mono text-slate-700">
                          BillState: {fromStateCode} | DispState: {String(actualFromStateCode).padStart(2, "0")}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">BOE Doc No (docNo)</span>
                          <input
                            value={docNo}
                            onChange={(e) => setDocNo(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                          />
                        </label>
                        <label className="space-y-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">BOE Date (ISO)</span>
                          <input
                            type="date"
                            value={docDateIso}
                            onChange={(e) => setDocDateIso(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono"
                          />
                        </label>
                      </div>
                      <label className="block space-y-0.5">
                        <span className="text-[10px] font-semibold text-slate-500">Bill From — Foreign Seller (fromTrdName)</span>
                        <input
                          value={supplierName}
                          onChange={(e) => setSupplierName(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold"
                        />
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">ICD / Port Preset</span>
                          <select
                            value={portCode}
                            onChange={(e) => handlePortPresetChange(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono font-bold"
                          >
                            <option value="NA">N/A (Clear / Custom Dispatch)</option>
                            {Object.keys(ICD_PORT_DIRECTORY).map((pk) => (
                              <option key={pk} value={pk}>
                                {pk} ({ICD_PORT_DIRECTORY[pk].place})
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="space-y-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">Dispatch PIN (fromPincode)</span>
                          <input
                            value={fromPincode}
                            maxLength={6}
                            onChange={(e) => handleFromPincodeInput(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                          />
                        </label>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">Dispatch State (Auto from PIN)</span>
                          <select
                            value={String(actualFromStateCode).padStart(2, "0")}
                            onChange={(e) => setActualFromStateCode(Number(e.target.value) || 8)}
                            className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-semibold bg-emerald-50/40"
                          >
                            {GST_STATE_CODES.map((st) => (
                              <option key={st.code} value={st.code}>
                                {st.code} - {st.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="space-y-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">Dispatch Place (fromPlace)</span>
                          <input
                            value={fromPlace}
                            onChange={(e) => setFromPlace(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                          />
                        </label>
                      </div>
                      <label className="block space-y-0.5">
                        <span className="text-[10px] font-semibold text-slate-500">Dispatch Address Line 1 (fromAddr1)</span>
                        <input
                          value={fromAddr1}
                          onChange={(e) => setFromAddr1(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                        />
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">Dispatch Address Line 2 (fromAddr2)</span>
                          <input
                            value={fromAddr2}
                            onChange={(e) => setFromAddr2(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                          />
                        </label>
                        <label className="space-y-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">Other / Fine Value (₹)</span>
                          <input
                            type="number"
                            value={fineOthValue}
                            onChange={(e) => setFineOthValue(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                          />
                        </label>
                      </div>
                    </div>

                    {/* Column 2: Separated Party Registered Profile (Bill To) vs Actual Ship To Delivery Address */}
                    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 text-xs">
                      <div className="space-y-2">
                        <div className="font-bold text-slate-900 flex items-center justify-between border-b border-slate-100 pb-1.5">
                          <span className="inline-flex items-center gap-1.5">
                            <ShieldCheck className="h-4 w-4 text-emerald-600" />
                            A. Party Profile (Registered / Bill To)
                          </span>
                          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-mono text-emerald-800">
                            State: {String(toStateCode).padStart(2, "0")}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="space-y-0.5">
                            <span className="text-[10px] font-semibold text-slate-500">Purchaser GSTIN (userGstin)</span>
                            <input
                              value={userGstin}
                              onChange={(e) => {
                                const g = e.target.value.toUpperCase();
                                setUserGstin(g);
                                const gstSt = Number(g.slice(0, 2));
                                if (/^[0-9]{2}/.test(g) && gstSt >= 1 && gstSt <= 38) {
                                  setToStateCode(gstSt);
                                }
                              }}
                              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                            />
                          </label>
                          <label className="space-y-0.5">
                            <span className="text-[10px] font-semibold text-slate-500">Registered State</span>
                            <select
                              value={String(toStateCode).padStart(2, "0")}
                              onChange={(e) => setToStateCode(Number(e.target.value) || 7)}
                              className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-semibold"
                            >
                              {GST_STATE_CODES.map((st) => (
                                <option key={st.code} value={st.code}>
                                  {st.code} - {st.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                        <label className="block space-y-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">Purchaser Trade Name (toTrdName)</span>
                          <input
                            value={consigneeName}
                            onChange={(e) => setConsigneeName(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold"
                          />
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="space-y-0.5 col-span-2">
                            <span className="text-[10px] font-semibold text-slate-500">Registered Address Line 1</span>
                            <input
                              value={regAddr1}
                              onChange={(e) => applyRegUpdate({ addr1: e.target.value })}
                              placeholder="Registered street / building (auto-syncs Ship To if checked)"
                              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                            />
                          </label>
                          <label className="space-y-0.5">
                            <span className="text-[10px] font-semibold text-slate-500">Registered Line 2</span>
                            <input
                              value={regAddr2}
                              onChange={(e) => applyRegUpdate({ addr2: e.target.value })}
                              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                            />
                          </label>
                          <div className="grid grid-cols-2 gap-1.5">
                            <label className="space-y-0.5">
                              <span className="text-[10px] font-semibold text-slate-500">Reg City</span>
                              <input
                                value={regPlace}
                                onChange={(e) => applyRegUpdate({ place: e.target.value })}
                                className="w-full rounded-lg border border-slate-300 px-2 py-1.5"
                              />
                            </label>
                            <label className="space-y-0.5">
                              <span className="text-[10px] font-semibold text-slate-500">Reg PIN</span>
                              <input
                                value={regPincode}
                                maxLength={6}
                                onChange={(e) => applyRegUpdate({ pincode: e.target.value.replace(/\D/g, "").slice(0, 6) })}
                                className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono font-bold"
                              />
                            </label>
                          </div>
                        </div>
                      </div>

                      {/* Sub-block B: Separate Ship-To / Delivery Warehouse Address */}
                      <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span className="font-bold text-[#4c3cce]">
                            B. Ship To — Delivery Location (जहाँ माल भेजना है)
                          </span>
                          <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={shipSameAsReg}
                              onChange={(e) => handleShipSameAsRegToggle(e.target.checked)}
                              className="rounded border-slate-300 text-[#4c3cce]"
                            />
                            Same as Registered
                          </label>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="space-y-0.5">
                            <span className="text-[10px] font-semibold text-slate-600">Ship-To PIN (toPincode)*</span>
                            <input
                              value={consigneePincode}
                              maxLength={6}
                              onChange={(e) => {
                                if (shipSameAsReg) handleShipSameAsRegToggle(false);
                                handleShipPincodeInput(e.target.value);
                              }}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono font-bold"
                            />
                          </label>
                          <label className="space-y-0.5">
                            <span className="text-[10px] font-semibold text-slate-600">Ship-To State (Auto from PIN)</span>
                            <select
                              value={String(actualToStateCode).padStart(2, "0")}
                              onChange={(e) => setActualToStateCode(Number(e.target.value) || 7)}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-semibold"
                            >
                              {GST_STATE_CODES.map((st) => (
                                <option key={st.code} value={st.code}>
                                  {st.code} - {st.name}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                        <label className="block space-y-0.5">
                          <span className="text-[10px] font-semibold text-slate-600">Ship-To Address Line 1 (toAddr1)</span>
                          <input
                            value={consigneeAddr1}
                            onChange={(e) => {
                              if (shipSameAsReg) setShipSameAsReg(false);
                              setConsigneeAddr1(e.target.value);
                            }}
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                          />
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="space-y-0.5">
                            <span className="text-[10px] font-semibold text-slate-600">Ship-To Line 2 (toAddr2)</span>
                            <input
                              value={consigneeAddr2}
                              onChange={(e) => {
                                if (shipSameAsReg) setShipSameAsReg(false);
                                setConsigneeAddr2(e.target.value);
                              }}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                            />
                          </label>
                          <label className="space-y-0.5">
                            <span className="text-[10px] font-semibold text-slate-600">Delivery City (toPlace)</span>
                            <input
                              value={consigneePlace}
                              onChange={(e) => {
                                if (shipSameAsReg) setShipSameAsReg(false);
                                setConsigneePlace(e.target.value);
                              }}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                            />
                          </label>
                        </div>
                      </div>
                    </div>

                    {/* Column 3: Transporter, Auto Distance & Route Summary */}
                    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5 text-xs">
                      <div className="font-bold text-slate-900 flex items-center justify-between border-b border-slate-100 pb-1.5">
                        <span className="inline-flex items-center gap-1.5">
                          <Truck className="h-4 w-4 text-amber-600" />
                          Transporter &amp; Part-B Distance
                        </span>
                        <button
                          type="button"
                          disabled={distanceBusy}
                          onClick={() => void handleCalcDistance(false)}
                          className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                        >
                          {distanceBusy ? "Calculating..." : "Auto PIN Distance"}
                        </button>
                      </div>
                      {routePlaceInfo && (
                        <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] text-emerald-900">
                          <strong>{routePlaceInfo.fromPlace}</strong> → <strong>{routePlaceInfo.toPlace}</strong> ({routePlaceInfo.source})
                        </div>
                      )}
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">Distance (km)</span>
                          <input
                            type="number"
                            value={transDistanceKm}
                            onChange={(e) => setTransDistanceKm(e.target.value)}
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                          />
                        </label>
                        <label className="space-y-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">Vehicle No.</span>
                          <input
                            value={vehicleNo}
                            onChange={(e) => setVehicleNo(e.target.value.toUpperCase())}
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono uppercase"
                          />
                        </label>
                      </div>
                      <label className="block space-y-0.5">
                        <span className="text-[10px] font-semibold text-slate-500">Transporter GSTIN/ID</span>
                        <input
                          value={transporterId}
                          onChange={(e) => setTransporterId(e.target.value.toUpperCase())}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                        />
                      </label>
                      <label className="block space-y-0.5">
                        <span className="text-[10px] font-semibold text-slate-500">Transporter Name</span>
                        <input
                          value={transporterName}
                          onChange={(e) => setTransporterName(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                        />
                      </label>
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: Dual-Column Item List + Tally Master Fuzzy Matcher + Tally XML / Sheet2 Controls */}
              {workflowTab === "items" && (
                <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                          <Sparkles className="h-4 w-4 text-[#4c3cce]" />
                          Items ({rows.length}) — Tally Stock Master Fuzzy Match + Dual E-Way (`productName` vs `productDesc`)
                        </h3>
                        <p className="text-[11px] text-slate-600">
                          Matched items reuse your existing Tally StockItem (even if BOE HSN updated for current date). Unmatched items auto-generate &lt;STOCKITEM ACTION=&quot;Create&quot;&gt; in Tally XML.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => tallyMasterInputRef.current?.click()}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-violet-300 bg-violet-50 px-3 py-1.5 text-[11px] font-bold text-violet-900 hover:bg-violet-100"
                        >
                          <Database className="h-3.5 w-3.5" />
                          {effectiveTallyMaster.length > 0
                            ? `Update Tally Master (${effectiveTallyMaster.length.toLocaleString("en-IN")} items)`
                            : "Upload Tally Master (.csv/.txt/.xml)"}
                        </button>
                        {effectiveTallyMaster.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              const n = applyMasterMatchToCurrentRows(effectiveTallyMaster);
                              notifyOk(`Re-matched ${rows.length} BOE items -> ${n} reused from Tally Master ✓`);
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-[11px] font-bold text-[#4c3cce] hover:bg-indigo-50"
                          >
                            <RefreshCw className="h-3 w-3" />
                            Re-Match All
                          </button>
                        )}
                        {uploadedMasterItems.length > 0 && (
                          <button
                            type="button"
                            onClick={handleClearLocalTallyMaster}
                            className="rounded-lg border border-rose-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50"
                          >
                            Clear Master
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Tally Master Summary + Forex / Ledger Config Row */}
                    {tallyMasterReport && (
                      <div className="rounded-lg border border-violet-200 bg-violet-50/60 px-3 py-2 text-[11px] text-violet-950 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          <strong>Format:</strong> {tallyMasterReport.format} • <strong>{tallyMasterReport.validNamedItems.toLocaleString("en-IN")}</strong> named items
                          {tallyMasterReport.withHsnCount > 0 ? ` • ${tallyMasterReport.withHsnCount.toLocaleString("en-IN")} with HSN` : ""}
                          {tallyMasterReport.skippedBlankNames > 0 ? ` • ⚠ ${tallyMasterReport.skippedBlankNames} blank names in raw ODBC` : ""}
                        </span>
                        <span className="text-[10px] font-semibold text-violet-800">{tallyMasterReport.recommendationNote}</span>
                      </div>
                    )}

                    <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-[11px]">
                      <label className="space-y-0.5">
                        <span className="font-semibold text-slate-600">Invoice No.</span>
                        <input
                          value={invoiceNo}
                          onChange={(e) => setInvoiceNo(e.target.value)}
                          className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="font-semibold text-slate-600">Ex. Rate ({currencyCode}→₹)</span>
                        <input
                          type="number"
                          step="0.01"
                          value={exchangeRateStr}
                          onChange={(e) => setExchangeRateStr(e.target.value)}
                          className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono font-bold"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="font-semibold text-slate-600">Godown (Sheet2/XML)</span>
                        <input
                          value={godownName}
                          onChange={(e) => setGodownName(e.target.value)}
                          className="w-full rounded border border-slate-300 bg-white px-2 py-1"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="font-semibold text-slate-600">Purchase Ledger</span>
                        <input
                          value={purchaseLedgerName}
                          onChange={(e) => setPurchaseLedgerName(e.target.value)}
                          className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="font-semibold text-slate-600">BCD / SWS Ledgers</span>
                        <div className="flex gap-1">
                          <input
                            value={bcdLedgerName}
                            onChange={(e) => setBcdLedgerName(e.target.value)}
                            className="w-1/2 rounded border border-slate-300 bg-white px-1.5 py-1 font-mono text-[10px]"
                          />
                          <input
                            value={swsLedgerName}
                            onChange={(e) => setSwsLedgerName(e.target.value)}
                            className="w-1/2 rounded border border-slate-300 bg-white px-1.5 py-1 font-mono text-[10px]"
                          />
                        </div>
                      </label>
                      <label className="space-y-0.5">
                        <span className="font-semibold text-slate-600">Duty Payable Ledger</span>
                        <input
                          value={dutyPayableLedgerName}
                          onChange={(e) => setDutyPayableLedgerName(e.target.value)}
                          className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                        />
                      </label>
                    </div>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="bg-slate-100 text-[10px] uppercase text-slate-600">
                        <tr>
                          <th className="py-2 px-2 text-left w-10">#</th>
                          <th className="py-2 px-2 text-left min-w-[200px]">Product Name (Master Books)</th>
                          <th className="py-2 px-2 text-left min-w-[210px]">Product Description (BOE GST)</th>
                          <th className="py-2 px-2 text-left w-24">HSN Code</th>
                          <th className="py-2 px-2 text-right w-20">Qty</th>
                          <th className="py-2 px-2 text-center w-20">Unit</th>
                          <th className="py-2 px-2 text-right w-36">Taxable (AV+BCD+SWS)</th>
                          <th className="py-2 px-2 text-right w-20">IGST %</th>
                          <th className="py-2 px-2 text-right w-28">IGST ₹ (Tax×%)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {rows.map((r, idx) => (
                          <tr key={r.itemNo} className="hover:bg-indigo-50/20">
                            <td className="py-2 px-2 font-mono text-slate-500">{r.itemNo}</td>
                            <td className="py-2 px-2 space-y-1">
                              <input
                                value={r.productName}
                                list={`util-master-items-${idx}`}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  const hit = effectiveTallyMaster.find(
                                    (it) => it.name.trim().toLowerCase() === val.trim().toLowerCase()
                                  );
                                  setRows((prev) =>
                                    prev.map((x, i) =>
                                      i === idx
                                        ? {
                                            ...x,
                                            productName: val,
                                            matchedMasterId: hit?.id || null,
                                            createNewInXml: !hit,
                                            stockGroupParent: hit?.parentGroup || x.stockGroupParent,
                                            confidence: hit ? 100 : x.confidence,
                                            tallyMatchNote: hit
                                              ? `Exact Master "${hit.name}" (${hit.baseUnit}) reused`
                                              : "Custom / New item (<STOCKITEM ACTION=\"Create\"> in XML)",
                                          }
                                        : x
                                    )
                                  );
                                }}
                                className="w-full rounded border border-emerald-300 bg-emerald-50/30 px-2 py-1 font-semibold text-slate-900"
                              />
                              <datalist id={`util-master-items-${idx}`}>
                                {(r.tallySuggestions.length > 0 ? r.tallySuggestions : effectiveTallyMaster.slice(0, 120)).map((it, sIdx) => (
                                  <option key={sIdx} value={it.name} />
                                ))}
                              </datalist>
                              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setRows((prev) =>
                                      prev.map((x, i) =>
                                        i === idx ? { ...x, createNewInXml: !x.createNewInXml } : x
                                      )
                                    )
                                  }
                                  className={`rounded px-1.5 py-0.5 font-bold border ${
                                    !r.createNewInXml
                                      ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                                      : "border-amber-300 bg-amber-50 text-amber-800"
                                  }`}
                                >
                                  {!r.createNewInXml
                                    ? `Reuse Tally Master (${r.confidence}%)`
                                    : "+ New <STOCKITEM> in XML"}
                                </button>
                                {r.hsnChangedFromMaster && (
                                  <span className="rounded bg-indigo-50 px-1.5 py-0.5 font-semibold text-indigo-800">
                                    BOE HSN Updated
                                  </span>
                                )}
                              </div>
                              {r.tallySuggestions.length > 0 && r.createNewInXml && (
                                <div className="flex flex-wrap gap-1">
                                  {r.tallySuggestions.slice(0, 2).map((sg, sIdx) => (
                                    <button
                                      key={sIdx}
                                      type="button"
                                      onClick={() =>
                                        setRows((prev) =>
                                          prev.map((x, i) =>
                                            i === idx
                                              ? {
                                                  ...x,
                                                  productName: sg.name,
                                                  createNewInXml: false,
                                                  confidence: sg.score,
                                                  stockGroupParent: sg.parentGroup,
                                                  tallyMatchNote: `Picked Master "${sg.name}" (${sg.baseUnit})`,
                                                }
                                              : x
                                          )
                                        )
                                      }
                                      className="rounded border border-violet-200 bg-violet-50 px-1.5 py-0.5 text-[9px] font-semibold text-violet-800 hover:bg-violet-100"
                                    >
                                      Use: {sg.name.slice(0, 28)} ({sg.baseUnit}, {sg.score}%)
                                    </button>
                                  ))}
                                </div>
                              )}
                            </td>
                            <td className="py-2 px-2 space-y-1">
                              <input
                                value={r.productDesc}
                                onChange={(e) =>
                                  setRows((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, productDesc: e.target.value } : x))
                                  )
                                }
                                className="w-full rounded border border-indigo-200 bg-indigo-50/30 px-2 py-1 font-medium text-slate-900"
                              />
                              <div className="text-[10px] text-indigo-700">Verbatim BOE / Invoice GST Head</div>
                            </td>
                            <td className="py-2 px-2">
                              <input
                                value={r.hsnCode}
                                onChange={(e) =>
                                  setRows((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, hsnCode: e.target.value.replace(/\D/g, "").slice(0, 8) } : x
                                    )
                                  )
                                }
                                className="w-full rounded border border-slate-300 px-2 py-1 font-mono"
                              />
                            </td>
                            <td className="py-2 px-2">
                              <input
                                type="number"
                                value={r.quantity}
                                onChange={(e) =>
                                  setRows((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, quantity: Number(e.target.value) || 0 } : x))
                                  )
                                }
                                className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-right"
                              />
                            </td>
                            <td className="py-2 px-2">
                              <input
                                value={r.qtyUnit}
                                onChange={(e) =>
                                  setRows((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, qtyUnit: e.target.value.toUpperCase().slice(0, 6) } : x
                                    )
                                  )
                                }
                                className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-center uppercase"
                              />
                            </td>
                            <td className="py-2 px-2 space-y-0.5">
                              <input
                                type="number"
                                step="0.01"
                                value={r.taxableAmount}
                                onChange={(e) => {
                                  setTaxManuallyEdited(true);
                                  setRows((prev) =>
                                    prev.map((x, i) =>
                                      i === idx ? { ...x, taxableAmount: Number(e.target.value) || 0 } : x
                                    )
                                  );
                                }}
                                className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-right font-semibold"
                              />
                              <div className="text-[9px] font-mono text-slate-500 text-right">
                                AV {fmtInr(r.assessableValueInr)} + BCD {fmtInr(r.bcdAmountInr)} + SWS {fmtInr(r.swsAmountInr)}
                                {r.caidcAmountInr > 0 ? ` + CAIDC ${fmtInr(r.caidcAmountInr)}` : ""}
                                {r.otherCustomDutyInr > 0 ? ` + Addl/SG ${fmtInr(r.otherCustomDutyInr)}` : ""}
                              </div>
                            </td>
                            <td className="py-2 px-2">
                              <input
                                type="number"
                                value={r.igstRate}
                                onChange={(e) => {
                                  setTaxManuallyEdited(true);
                                  setRows((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, igstRate: Number(e.target.value) || 0 } : x))
                                  );
                                }}
                                className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-right"
                              />
                            </td>
                            <td className="py-2 px-2 text-right">
                              <div className="font-mono font-bold text-[#4c3cce]">
                                ₹{fmtInr(Number(((r.taxableAmount * r.igstRate) / 100).toFixed(2)))}
                              </div>
                              <div className="text-[9px] font-mono text-emerald-700">
                                Rev: ₹
                                {r.igstRate > 0
                                  ? fmtInr(
                                      Number(
                                        (
                                          (Number(((r.taxableAmount * r.igstRate) / 100).toFixed(2)) * 100) /
                                          r.igstRate
                                        ).toFixed(2)
                                      )
                                    )
                                  : fmtInr(r.taxableAmount)}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot className="bg-slate-50 border-t-2 border-slate-200 text-xs font-bold text-slate-900">
                        <tr>
                          <td colSpan={6} className="py-2.5 px-3 text-right">
                            Total ({rows.length} BOE Items):
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono">
                            ₹{fmtInr(rows.reduce((s, x) => s + x.taxableAmount, 0))}
                          </td>
                          <td className="py-2.5 px-2 text-right text-[10px] text-slate-500">Sum IGST →</td>
                          <td className="py-2.5 px-2 text-right font-mono text-[#4c3cce]">
                            ₹{fmtInr(rows.reduce((s, x) => s + Number(((x.taxableAmount * x.igstRate) / 100).toFixed(2)), 0))}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                </div>
              )}

              {/* Validation + Download JSON Bar (Always Visible at Bottom or Focused in Tab 4) */}
              <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <CheckCircle2
                      className={`h-5 w-5 ${validation?.ok ? "text-emerald-600" : "text-amber-600"}`}
                    />
                    <div>
                      <div className="text-xs font-bold text-slate-900">
                        NIC E-Way Bill Portal Validation (`version: 1.0.0621`):{" "}
                        <span className={validation?.ok ? "text-emerald-700" : "text-amber-700"}>
                          {validation?.ok ? "ALL 6 CHECKS PASSED — READY FOR PORTAL UPLOAD" : "CHECK WARNINGS BELOW"}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowRawJson((v) => !v)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      {showRawJson ? "Hide JSON Preview" : "Show JSON Preview"}
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadCalcCsv}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                    >
                      <FileSpreadsheet className="h-3.5 w-3.5" />
                      Calc Sheet (Excel CSV)
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadTallyWorkbookXlsx}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-3 py-2 text-xs font-bold text-teal-900 hover:bg-teal-100"
                    >
                      <FileSpreadsheet className="h-3.5 w-3.5" />
                      Tally Sheet2 (V1-V3 .xlsx)
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadTallyXml}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-violet-700 px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:bg-violet-800"
                    >
                      <FileCode2 className="h-4 w-4" />
                      Download Tally XML
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyJson()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs font-bold text-[#4c3cce] hover:bg-indigo-100"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Copy JSON
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadJson}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-[#3f31b8]"
                    >
                      <Download className="h-4 w-4" />
                      Download EWAY_BILL.json
                    </button>
                  </div>
                </div>

                {validation && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-[11px]">
                    {validation.checks.map((c, idx) => (
                      <div
                        key={idx}
                        className={`rounded-lg border px-2.5 py-1.5 ${
                          c.ok
                            ? "border-emerald-200 bg-emerald-50/60 text-emerald-900"
                            : "border-amber-200 bg-amber-50/80 text-amber-900"
                        }`}
                      >
                        <div className="font-bold">
                          {c.ok ? "✓" : "⚠"} {c.label}
                        </div>
                        <div className="text-[10px] font-mono opacity-85 truncate">{c.detail}</div>
                      </div>
                    ))}
                  </div>
                )}

                {(workflowTab === "json" || showRawJson) && (
                  <pre className="max-h-72 overflow-auto rounded-xl bg-slate-900 p-3.5 text-[11px] font-mono text-emerald-300 leading-relaxed">
                    {jsonString}
                  </pre>
                )}
              </div>
            </>
          )}
        </div>
      )}
      {activeTool === "tds_working" && (
        <TdsWorkingPanel
          publicMode={publicMode}
          defaultTan={currentEntity?.tan_number || ""}
          defaultName={currentEntity?.name || ""}
          onStatus={onStatus}
          onError={onError}
        />
      )}
    </div>
  );
}
