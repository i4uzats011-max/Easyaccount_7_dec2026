"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { csvSafeCell } from "@/lib/csv-safe";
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
  validateNicBoeEwayJson,
  type NicEwayBillPayload,
} from "@/lib/eway-boe-json";
import {
  buildTallyImportWorkbookXlsx,
} from "@/lib/tally-workbook-export";
import {
  buildTallyImportPurchaseXml,
  matchTallyPartyLedgerName,
  mergeTallyMasterCatalogs,
  type TallyMasterParseReport,
  type TallyMasterStockCandidate,
  type TallySampleVoucherTemplate,
  matchBoeLinesToTallyMaster,
  decodeUploadedTextBytes,
  parseTallyMasterUploadText,
  parseTallySampleVoucherXml,
} from "@/lib/tally-stock-matcher";
import {
  clearPersistedTallyMaster,
  clearPersistedTallySampleTemplate,
  loadPersistedTallyMaster,
  loadPersistedTallySampleTemplate,
  savePersistedTallyMaster,
  savePersistedTallySampleTemplate,
} from "@/lib/tally-master-storage";
import { extractPanFromGstin, GST_STATE_CODES } from "@/lib/gstin-utils";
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
  tallyOriginalName?: string;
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

export interface UtilitiesPanelProps {
  publicMode?: boolean;
  defaultTool?: "boe_eway_json" | "tds_working" | "tally_xml";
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

  const [activeTool, setActiveTool] = useState<"boe_eway_json" | "tds_working" | "tally_xml">(defaultTool);
  const [tallyWizardStep, setTallyWizardStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [step1Done, setStep1Done] = useState(false);
  const [masterBusy, setMasterBusy] = useState(false);
  const [masterFileNames, setMasterFileNames] = useState<string[]>([]);
  const [masterSavedAt, setMasterSavedAt] = useState<string>("");
  const [masterSearchQuery, setMasterSearchQuery] = useState("");
  const [showMasterPreview, setShowMasterPreview] = useState(false);
  const [showRawXml, setShowRawXml] = useState(false);
  const [createSupplierLedgerInXml, setCreateSupplierLedgerInXml] = useState(true);
  const [autoCreateRequiredLedgers, setAutoCreateRequiredLedgers] = useState(true);
  const [useForexInTallyXml, setUseForexInTallyXml] = useState(true);
  const [tallyCompanyOverride, setTallyCompanyOverride] = useState("");
  const [igstLedgerPrefix, setIgstLedgerPrefix] = useState("INPUT IGST");
  const [baseCurrencySymbol, setBaseCurrencySymbol] = useState("?");
  const [sampleTemplate, setSampleTemplate] = useState<TallySampleVoucherTemplate | null>(null);
  const tallySampleInputRef = useRef<HTMLInputElement | null>(null);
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
  const [dispatchCustomEdited, setDispatchCustomEdited] = useState(false);

  // Seller / Foreign Exporter + Customs Port Dispatch Profile (From)
  const [docNo, setDocNo] = useState("");
  const [docDateIso, setDocDateIso] = useState("");
  const [portCode, setPortCode] = useState("INCML6");
  const [fromAddr1, setFromAddr1] = useState(ICD_PORT_DIRECTORY.INCML6.addr1);
  const [fromAddr2, setFromAddr2] = useState("");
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
  const [transDistanceKm, setTransDistanceKm] = useState("");
  const [fineOthValue, setFineOthValue] = useState("0");

  const [rows, setRows] = useState<EditableEwayRow[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const tallyMasterInputRef = useRef<HTMLInputElement | null>(null);

  // Tally Master Knowledge + XML / V1-V3 Sheet2 Export Config
  const [invoiceNo, setInvoiceNo] = useState("");
  const [currencyCode, setCurrencyCode] = useState("USD");
  const [exchangeRateStr, setExchangeRateStr] = useState("85.5");
  const [godownName, setGodownName] = useState("Main Location");
  const [voucherTypeName, setVoucherTypeName] = useState("Purchase");
  const [purchaseLedgerName, setPurchaseLedgerName] = useState("IMPORT PURCHASE");
  const [dutyPayableLedgerName, setDutyPayableLedgerName] = useState("DUTY PAYABLE");
  const [bcdLedgerName, setBcdLedgerName] = useState("BCD");
  const [swsLedgerName, setSwsLedgerName] = useState("SWS 10% NEW");
  const [otherCustomDutyLedgerName, setOtherCustomDutyLedgerName] = useState("CUSTOM DUTY OTHER");
  const [igstRateLedgerMap, setIgstRateLedgerMap] = useState<Record<string, string>>({});
  const [masterLedgerNames, setMasterLedgerNames] = useState<string[]>([
    "IMPORT PURCHASE",
    "INPUT IGST 18%",
    "INPUT IGST 5%",
    "INPUT IGST 12%",
    "INPUT IGST 28%",
    "INPUT IGST 40%",
    "IGST 18%",
    "IGST 40%",
    "IGST 5%",
    "BCD",
    "SWS",
    "SWS 10% NEW",
    "CUSTOM DUTY OTHER",
    "DUTY PAYABLE",
  ]);
  const [masterVoucherTypes, setMasterVoucherTypes] = useState<string[]>([
    "Purchase",
    "Import Purchase",
    "Other Purchase",
  ]);
  const [uploadedMasterItems, setUploadedMasterItems] = useState<TallyMasterStockCandidate[]>([]);
  const [masterStockGroups, setMasterStockGroups] = useState<string[]>([
    "Check",
    "Primary",
    "ELECTRONIC ITEM",
    "AUTO PARTS",
    "CAR ACCESORIES",
    "MOBILE ACCESSORIES",
    "PLASTIC ITEM",
    "WOODEN ITEM",
    "MACHINE",
    "OTHER",
  ]);
  const [tallyMasterReport, setTallyMasterReport] = useState<TallyMasterParseReport | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return;
      const savedTpl = loadPersistedTallySampleTemplate();
      if (savedTpl) {
        setSampleTemplate(savedTpl);
        if (savedTpl.voucherTypeName) setVoucherTypeName(savedTpl.voucherTypeName);
        if (savedTpl.purchaseLedgerName) setPurchaseLedgerName(savedTpl.purchaseLedgerName);
        if (savedTpl.bcdLedgerName) setBcdLedgerName(savedTpl.bcdLedgerName);
        if (savedTpl.swsLedgerName) setSwsLedgerName(savedTpl.swsLedgerName);
        if (savedTpl.otherCustomDutyLedgerName) setOtherCustomDutyLedgerName(savedTpl.otherCustomDutyLedgerName);
        if (savedTpl.dutyPayableLedgerName) setDutyPayableLedgerName(savedTpl.dutyPayableLedgerName);
        if (savedTpl.igstLedgerPrefix) setIgstLedgerPrefix(savedTpl.igstLedgerPrefix);
        if (savedTpl.igstLedgersByRate) setIgstRateLedgerMap(savedTpl.igstLedgersByRate);
        if (savedTpl.godownName) setGodownName(savedTpl.godownName);
        setUseForexInTallyXml(savedTpl.usesForexAmounts !== false);
        if (savedTpl.baseCurrencySymbol) setBaseCurrencySymbol(savedTpl.baseCurrencySymbol);
        if (savedTpl.companyName) setTallyCompanyOverride((prev) => prev || savedTpl.companyName);
        if (savedTpl.allLedgerNames?.length) {
          setMasterLedgerNames((prev) => Array.from(new Set([...prev, ...savedTpl.allLedgerNames!])).sort());
        }
        if (savedTpl.voucherTypes?.length) {
          setMasterVoucherTypes((prev) => Array.from(new Set([...prev, ...savedTpl.voucherTypes!])).sort());
        }
      }
    });
    void loadPersistedTallyMaster().then((saved) => {
      if (!active || !saved) return;
      if (saved.ledgers && saved.ledgers.length > 0) {
        setMasterLedgerNames((prev) => Array.from(new Set([...prev, ...saved.ledgers!])).sort());
      }
      if (saved.voucherTypes && saved.voucherTypes.length > 0) {
        setMasterVoucherTypes((prev) => Array.from(new Set([...prev, ...saved.voucherTypes!])).sort());
      }
      if (saved.items.length === 0) return;
      setUploadedMasterItems(saved.items);
      setMasterFileNames(saved.fileNames || ["Saved Browser Master"]);
      setMasterSavedAt(saved.savedAtIso || "");
      setStep1Done(saved.step1Done !== false);
      if (saved.stockGroups && saved.stockGroups.length > 0) {
        setMasterStockGroups((prev) => Array.from(new Set([...prev, ...saved.stockGroups])).sort());
      }
      setTallyMasterReport({
        format: "EXCEL_LIST_OF_ITEMS",
        totalRowsScanned: saved.items.length,
        validNamedItems: saved.items.length,
        skippedBlankNames: 0,
        withHsnCount: saved.items.filter((i) => Boolean(i.hsnCode)).length,
        withGstCount: saved.items.length,
        withAltUnitCount: saved.items.filter((i) => Boolean(i.additionalUnit)).length,
        stockGroups: saved.stockGroups,
        recommendationNote: `Restored ${saved.items.length.toLocaleString("en-IN")} saved Excel Master items from browser memory.`,
        items: saved.items,
      });
    });
    return () => {
      active = false;
    };
  }, []);

  const effectiveTallyMaster = useMemo<TallyMasterStockCandidate[]>(() => {
    if (uploadedMasterItems.length > 0) return uploadedMasterItems;
    if (!publicMode && inventoryItems.length > 0) {
      return inventoryItems.map((it) => {
        const cleanUnit = (raw: string, fallback = "") =>
          raw.replace(/[\u0000-\u001F\u007F]+/g, "").replace(/\bnot applicable\b/gi, "").trim().toUpperCase() || fallback;
        let extraAlt = "";
        try {
          const parsed = JSON.parse(it.extra_units || "[]");
          if (Array.isArray(parsed) && typeof parsed[0] === "string") {
            extraAlt = cleanUnit(parsed[0]);
          }
        } catch {}
        return {
          id: it.id,
          name: it.name,
          parentGroup: it.stock_group_name || "Check",
          baseUnit: cleanUnit(it.unit || "", "PCS"),
          additionalUnit: extraAlt,
          hsnCode: (it.hsn_code || "").replace(/\D/g, ""),
          gstRate: it.gst_rate !== null && it.gst_rate !== undefined && String(it.gst_rate).trim() !== "" ? Number(it.gst_rate) : 0,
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
    const pk = (parsedDraft.portCode || "").trim().toUpperCase();
    const portMeta = ICD_PORT_DIRECTORY[pk];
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
    setTransDocDateIso("");
    setPortCode(pk);
    setFromAddr1(b?.fromAddr1 || parsedDraft.portHeaderAddress || portMeta?.addr1 || "");
    setFromAddr2(b?.fromAddr2 && b.fromAddr2 !== "0" ? b.fromAddr2 : "");
    setFromPlace(b?.fromPlace || parsedDraft.portPlace || portMeta?.place || "");
    const resolvedFromPin = String(b?.fromPincode || parsedDraft.fromPincode || portMeta?.pincode || "");
    setFromPincode(resolvedFromPin);
    setFromStateCode(b?.fromStateCode || 99);
    const fromPinSt = indianPincodeToState(resolvedFromPin);
    setActualFromStateCode(b?.actualFromStateCode || fromPinSt?.stateCode || portMeta?.stateCode || 0);
    setFromGstin(b?.fromGstin || "URP");
    setSupplierName(parsedDraft.partyName || b?.fromTrdName || "");

    const gst = (parsedDraft.consigneeGstin || currentEntity?.gstin || b?.userGstin || saved.userGstin || "").toUpperCase();
    const rawToName = parsedDraft.consigneeName || currentEntity?.name || b?.toTrdName || saved.consigneeName || "";
    const toName = rawToName
      .replace(/[\r\n]+/g, " ")
      .replace(/^DECLARANT\b[\s:.\-]*/i, "")
      .replace(/\s+/g, " ")
      .trim();
    const resolvedRegPin = String(
      parsedDraft.toPincode || currentEntity?.pincode || saved.regPincode || (b?.toPincode && b.toPincode !== 110042 ? b.toPincode : "") || b?.toPincode || ""
    );
    const resolvedRegAddr1 = b?.toAddr1 || saved.regAddr1 || parsedDraft.consigneeAddress || currentEntity?.address || "";
    const resolvedRegAddr2 = b?.toAddr2 && b.toAddr2 !== "0" ? b.toAddr2 : saved.regAddr2 || "";
    const resolvedRegPlace = b?.toPlace || saved.regPlace || extractCityFromPinHint(resolvedRegPin) || "";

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
    setDispatchCustomEdited(derivedTransType === 3 || derivedTransType === 4);
    setTransType(derivedTransType);

    if (saved.transporterName && !transporterName) setTransporterName(saved.transporterName);
    if (saved.transporterId && !transporterId) setTransporterId(saved.transporterId);
    if (saved.vehicleNo && !vehicleNo) setVehicleNo(saved.vehicleNo);

    setFineOthValue(String(parsedDraft.fineInr || 0));
    const routeDist =
      ICD_ROUTE_DISTANCE_KM[`${resolvedFromPin}->${shipPin}`] ||
      estimateLocalPinDistanceKm(resolvedFromPin, shipPin);
    setTransDistanceKm(String(routeDist || parsedDraft.distanceKm || b?.transDistance || 0));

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

      const qtyUnitUp = (l.unit || "PCS").toUpperCase();
      const rawAltUnit = (l.altUnit || "").toUpperCase();
      const defaultAltUnit =
        rawAltUnit || (qtyUnitUp !== "KGS" ? "KGS" : "");

      return {
        itemNo: idx + 1,
        productName: masterAutoMap ? autoName : rawBoeDesc || l.itemName,
        productDesc: rawBoeDesc || l.itemName,
        tallyOriginalName: (m?.matchedTallyOriginalName || "").trim() || undefined,
        hsnCode: (l.hsnCode || "").replace(/\D/g, "").slice(0, 8),
        quantity: qtyVal,
        qtyUnit: qtyUnitUp,
        altQty: Number(l.altQty || 0),
        altUnit: defaultAltUnit,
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
        igstRate: typeof l.gstRate === "number" && Number.isFinite(l.gstRate) ? l.gstRate : 0,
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
    setTallyWizardStep(3);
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
      const json = await res.json().catch(() => ({}));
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
      const matchedEnt = json.matchedEntity as { id?: string; name?: string; gstin?: string | null; reason?: string } | null | undefined;
      if (!publicMode && matchedEnt?.id && matchedEnt.id !== currentEntity?.id) {
        onSelectEntityId?.(matchedEnt.id);
      }
      notifyOk(
        `${!publicMode && matchedEnt?.name ? `Auto-Selected Company: ${matchedEnt.name} (${matchedEnt.reason || matchedEnt.gstin || ""}) • ` : ""}Extracted ${json.draft?.lines?.length || 0} item(s) — fill any highlighted missing transport/profile fields to download JSON ✓`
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
      dispatchCustomEdited,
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
    if (typeof s.dispatchCustomEdited === "boolean") setDispatchCustomEdited(s.dispatchCustomEdited);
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
    setTimeout(() => URL.revokeObjectURL(url), 1000);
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

  function computeNextTransType(nextDispatchDiff: boolean, nextShipDiff: boolean): 1 | 2 | 3 | 4 {
    if (nextDispatchDiff && nextShipDiff) return 4;
    if (nextShipDiff) return 2;
    if (nextDispatchDiff) return 3;
    return 1;
  }

  function isShipAddressDifferent(opts?: {
    sameFlag?: boolean;
    shipPin?: string;
    shipState?: number;
    billState?: number;
    shipAddr1?: string;
    billAddr1?: string;
    billPin?: string;
  }): boolean {
    const same = opts?.sameFlag !== undefined ? opts.sameFlag : shipSameAsReg;
    const sPin = opts?.shipPin !== undefined ? opts.shipPin : consigneePincode;
    const sSt = opts?.shipState !== undefined ? opts.shipState : actualToStateCode;
    const bSt = opts?.billState !== undefined ? opts.billState : toStateCode;
    const sA1 = (opts?.shipAddr1 !== undefined ? opts.shipAddr1 : consigneeAddr1).trim();
    const bA1 = (opts?.billAddr1 !== undefined ? opts.billAddr1 : regAddr1).trim();
    const bPin = opts?.billPin !== undefined ? opts.billPin : regPincode;
    if (!same) return true;
    if (sSt !== bSt) return true;
    if (isValidIndianPincode(bPin) && isValidIndianPincode(sPin) && sPin !== bPin) return true;
    if (bA1 && sA1 && sA1 !== bA1) return true;
    return false;
  }

  function handlePortPresetChange(nextPort: string) {
    pushEditSnapshot();
    const pk = nextPort.trim().toUpperCase();
    setPortCode(pk);
    const shipDiff = isShipAddressDifferent();
    if (pk === "NA") {
      setFromAddr1("");
      setFromAddr2("");
      setFromPlace("");
      setFromPincode("");
      setRoutePlaceInfo(null);
      setDispatchCustomEdited(true);
      setTransType(computeNextTransType(true, shipDiff));
      notifyOk("Port set to N/A — Supply/Transaction mode updated for custom Dispatch From ✓");
      return;
    }
    const meta = ICD_PORT_DIRECTORY[pk];
    if (meta) {
      setFromAddr1(meta.addr1);
      setFromPlace(meta.place);
      const nextPin = String(meta.pincode);
      setFromPincode(nextPin);
      setActualFromStateCode(meta.stateCode);
      setDispatchCustomEdited(false);
      setTransType(computeNextTransType(false, shipDiff));
      const known =
        ICD_ROUTE_DISTANCE_KM[`${nextPin}->${consigneePincode}`] ||
        estimateLocalPinDistanceKm(nextPin, consigneePincode);
      if (known) setTransDistanceKm(String(known));
    }
  }

  function handleTransTypeChange(nextType: 1 | 2 | 3 | 4) {
    setTransType(nextType);
    setDispatchCustomEdited(nextType === 3 || nextType === 4);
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
      const nextActualTo = regSt?.stateCode || toStateCode;
      setActualToStateCode(nextActualTo);
      setTransType(computeNextTransType(dispatchCustomEdited, nextActualTo !== toStateCode));
    } else {
      setTransType(computeNextTransType(dispatchCustomEdited, true));
    }
  }

  function applyRegUpdate(patch: Partial<{ addr1: string; addr2: string; place: string; pincode: string }>) {
    const nextAddr1 = patch.addr1 !== undefined ? patch.addr1 : regAddr1;
    const nextAddr2 = patch.addr2 !== undefined ? patch.addr2 : regAddr2;
    const nextPin = patch.pincode !== undefined ? patch.pincode : regPincode;
    let nextPlace = patch.place !== undefined ? patch.place : regPlace;
    let nextToState = toStateCode;

    if (patch.pincode !== undefined && isValidIndianPincode(nextPin)) {
      const st = indianPincodeToState(nextPin);
      if (st && !/^[0-9]{2}[A-Z]{5}/.test(userGstin)) {
        nextToState = st.stateCode;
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
      let nextActualTo = actualToStateCode;
      if (patch.pincode !== undefined) {
        setConsigneePincode(nextPin);
        const shipSt = indianPincodeToState(nextPin);
        if (shipSt) {
          nextActualTo = shipSt.stateCode;
          setActualToStateCode(shipSt.stateCode);
        }
      }
      if (patch.place !== undefined || nextPlace !== regPlace) setConsigneePlace(nextPlace);
      setTransType(computeNextTransType(dispatchCustomEdited, nextActualTo !== nextToState));
    } else {
      const shipDiff = isShipAddressDifferent({
        sameFlag: false,
        billAddr1: nextAddr1,
        billPin: nextPin,
        billState: nextToState,
      });
      setTransType(computeNextTransType(dispatchCustomEdited, shipDiff));
    }
  }

  function handleDispatchFieldEdit(
    patch: Partial<{ addr1: string; addr2: string; place: string; stateCode: number }>
  ) {
    if (patch.addr1 !== undefined) setFromAddr1(patch.addr1);
    if (patch.addr2 !== undefined) setFromAddr2(patch.addr2);
    if (patch.place !== undefined) setFromPlace(patch.place);
    if (patch.stateCode !== undefined) setActualFromStateCode(patch.stateCode);

    const nextAddr1 = (patch.addr1 !== undefined ? patch.addr1 : fromAddr1).trim();
    const isPortDefault = /^PORT\s*:/i.test(nextAddr1) && portCode !== "NA";
    const nextDispatchDiff = !isPortDefault || patch.stateCode !== undefined;
    setDispatchCustomEdited(nextDispatchDiff);
    const shipDiff = isShipAddressDifferent();
    setTransType(computeNextTransType(nextDispatchDiff, shipDiff));
  }

  function handleFromPincodeInput(raw: string) {
    const fp = raw.replace(/\D/g, "").slice(0, 6);
    setFromPincode(fp);
    let nextActualFrom = actualFromStateCode;
    if (isValidIndianPincode(fp)) {
      const st = indianPincodeToState(fp);
      if (st) {
        nextActualFrom = st.stateCode;
        setActualFromStateCode(st.stateCode);
      }
      const hintCity = extractCityFromPinHint(fp);
      if (hintCity && (!fromPlace || fromPlace === extractCityFromPinHint(fromPincode))) {
        setFromPlace(hintCity);
      }
    }
    const portMeta = ICD_PORT_DIRECTORY[portCode];
    const matchesPortPin = Boolean(portMeta && String(portMeta.pincode) === fp && /^PORT\s*:/i.test(fromAddr1.trim()));
    const nextDispatchDiff = !matchesPortPin || !/^PORT\s*:/i.test(fromAddr1.trim()) || nextActualFrom !== (portMeta?.stateCode ?? 8);
    setDispatchCustomEdited(nextDispatchDiff);
    setTransType(computeNextTransType(nextDispatchDiff, isShipAddressDifferent()));
  }

  function handleShipAddressEdit(
    patch: Partial<{ addr1: string; addr2: string; place: string; stateCode: number }>
  ) {
    if (patch.addr1 !== undefined) setConsigneeAddr1(patch.addr1);
    if (patch.addr2 !== undefined) setConsigneeAddr2(patch.addr2);
    if (patch.place !== undefined) setConsigneePlace(patch.place);
    if (patch.stateCode !== undefined) setActualToStateCode(patch.stateCode);

    const nextAddr1 = patch.addr1 !== undefined ? patch.addr1 : consigneeAddr1;
    const nextActualTo = patch.stateCode !== undefined ? patch.stateCode : actualToStateCode;
    const differs =
      nextActualTo !== toStateCode ||
      (regAddr1.trim() !== "" && nextAddr1.trim() !== regAddr1.trim()) ||
      patch.addr1 !== undefined ||
      patch.addr2 !== undefined ||
      patch.place !== undefined;
    if (differs && shipSameAsReg) {
      setShipSameAsReg(false);
    }
    setTransType(computeNextTransType(dispatchCustomEdited, differs || !shipSameAsReg));
  }

  function handleShipPincodeInput(raw: string) {
    const tp = raw.replace(/\D/g, "").slice(0, 6);
    setConsigneePincode(tp);
    let nextActualTo = actualToStateCode;
    let nextBillState = toStateCode;
    let nextSame = shipSameAsReg;

    if (isValidIndianPincode(tp)) {
      const st = indianPincodeToState(tp);
      if (st) {
        nextActualTo = st.stateCode;
        setActualToStateCode(st.stateCode);
        if (shipSameAsReg && !/^[0-9]{2}[A-Z]{5}/.test(userGstin)) {
          nextBillState = st.stateCode;
          setToStateCode(st.stateCode);
        } else if (st.stateCode !== toStateCode) {
          nextSame = false;
          setShipSameAsReg(false);
        }
      }
      const hintCity = extractCityFromPinHint(tp);
      if (hintCity && (!consigneePlace || consigneePlace === "NEW DELHI" || consigneePlace === extractCityFromPinHint(consigneePincode))) {
        setConsigneePlace(hintCity);
        if (nextSame) setRegPlace(hintCity);
      }
    }
    if (isValidIndianPincode(regPincode) && isValidIndianPincode(tp) && tp !== regPincode) {
      nextSame = false;
      setShipSameAsReg(false);
    }
    if (nextSame) {
      setRegPincode(tp);
    }
    const shipDiff = !nextSame || nextActualTo !== nextBillState;
    setTransType(computeNextTransType(dispatchCustomEdited, shipDiff));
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
      const j = await res.json().catch(() => ({}));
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
      // Rule #23: NIC E-Way Bill JSON strictly uses the BOE item description
      itemNamesAndDescs: rows.map((r) => ({
        productName: r.productDesc || r.productName,
        productDesc: r.productDesc || r.productName,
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
      transDistanceKm: Number(transDistanceKm) || 0,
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
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    if (validation && !validation.ok) {
      const failedLabels = validation.checks.filter((c) => !c.ok).map((c) => c.label).join(", ");
      notifyErr(`Downloaded EWAY_BILL_${safeBoE}.json WITH WARNINGS — fix before NIC portal upload: ${failedLabels}`);
      return;
    }
    notifyOk(`Downloaded EWAY_BILL_${safeBoE}.json (NIC v1.0.0621 Ready for E-Way Portal Upload) ✓`);
  }

  async function handleCopyJson() {
    if (!jsonString) return;
    try {
      await navigator.clipboard.writeText(jsonString);
      notifyOk("Copied NIC E-Way Bill JSON to clipboard ✓");
    } catch {
      notifyErr("Clipboard blocked by browser — download the JSON file instead.");
    }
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

  function applySampleTemplateToState(parsed: TallySampleVoucherTemplate) {
    setSampleTemplate(parsed);
    setVoucherTypeName(parsed.voucherTypeName || "Purchase");
    setPurchaseLedgerName(parsed.purchaseLedgerName);
    setBcdLedgerName(parsed.bcdLedgerName);
    setSwsLedgerName(parsed.swsLedgerName);
    if (parsed.otherCustomDutyLedgerName) setOtherCustomDutyLedgerName(parsed.otherCustomDutyLedgerName);
    setDutyPayableLedgerName(parsed.dutyPayableLedgerName);
    setIgstLedgerPrefix(parsed.igstLedgerPrefix);
    setIgstRateLedgerMap(parsed.igstLedgersByRate || {});
    setGodownName(parsed.godownName);
    setUseForexInTallyXml(parsed.usesForexAmounts !== false);
    if (parsed.allLedgerNames?.length) {
      setMasterLedgerNames((prev) => Array.from(new Set([...prev, ...parsed.allLedgerNames!])).sort());
    }
    if (parsed.voucherTypes?.length) {
      setMasterVoucherTypes((prev) => Array.from(new Set([...prev, ...parsed.voucherTypes!])).sort());
    }
    if (parsed.baseCurrencySymbol) setBaseCurrencySymbol(parsed.baseCurrencySymbol);
    if (parsed.detectedCurrencyCode && parsed.detectedCurrencyCode !== "INR") {
      setCurrencyCode(parsed.detectedCurrencyCode);
    }
    if (!tallyCompanyOverride && parsed.companyName) setTallyCompanyOverride(parsed.companyName);
  }

  async function handleTallyMasterFileUpload(
    fileList: FileList | null,
    mode: "replace" | "merge" = "replace"
  ) {
    const files = Array.from(fileList || []).filter((f) => f.size > 0);
    if (files.length === 0) return;
    setMasterBusy(true);
    notifyErr(null);
    try {
      let parsedItems: TallyMasterStockCandidate[] = [];
      let parsedGroups: string[] = [];
      let parsedLedgers: string[] = [];
      let parsedVoucherTypes: string[] = [];
      let detectedTpl: TallySampleVoucherTemplate | null = null;
      let summaryNote = "";
      let primaryFormat: TallyMasterParseReport["format"] = "EXCEL_LIST_OF_ITEMS";
      const fileNames = files.map((f) => f.name);

      let isZipHeader = false;
      try {
        const hdr = new Uint8Array(await files[0].slice(0, 4).arrayBuffer());
        isZipHeader = hdr.length >= 2 && hdr[0] === 0x50 && hdr[1] === 0x4b;
      } catch {}

      const needsExcelApi =
        files.length > 1 ||
        isZipHeader ||
        files.some((f) => {
          const l = f.name.toLowerCase();
          return l.endsWith(".xlsx") || l.endsWith(".xlsm") || l.endsWith(".xls");
        });

      if (needsExcelApi) {
        const fd = new FormData();
        files.forEach((f) => fd.append("files", f));
        const res = await fetch("/api/public/tally-master-parse", { method: "POST", body: fd });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || "Failed to parse Excel Stock Master");
        parsedItems = (json.items || []) as TallyMasterStockCandidate[];
        parsedGroups = (json.stockGroups || []) as string[];
        parsedLedgers = (json.ledgers || []) as string[];
        parsedVoucherTypes = (json.voucherTypes || []) as string[];
        detectedTpl = (json.sampleTemplate as TallySampleVoucherTemplate | null) || null;
        primaryFormat = json.fileReports?.[0]?.format || "EXCEL_LIST_OF_ITEMS";
        summaryNote = (json.fileReports || [])
          .map((r: { fileName: string; validNamedItems: number; note?: string }) =>
            r.validNamedItems > 0
              ? `${r.fileName} (${r.validNamedItems.toLocaleString("en-IN")})`
              : `${r.fileName} (Format/Ledgers)`
          )
          .join(" + ");
      } else {
        const f = files[0];
        const bytes = new Uint8Array(await f.arrayBuffer());
        const decoded = decodeUploadedTextBytes(bytes);
        const report = parseTallyMasterUploadText(decoded);
        detectedTpl =
          f.name.toLowerCase().endsWith(".xml") || /<VOUCHER\b/i.test(decoded)
            ? parseTallySampleVoucherXml(decoded, f.name)
            : null;
        parsedLedgers = Array.from(
          new Set([...(report.ledgers || []), ...(detectedTpl?.allLedgerNames || [])])
        ).sort();
        parsedVoucherTypes = Array.from(
          new Set([...(report.voucherTypes || []), ...(detectedTpl?.voucherTypes || [])])
        ).sort();
        if (report.items.length === 0 && parsedLedgers.length === 0 && !detectedTpl) {
          throw new Error(`No named Tally Stock Items, Ledgers, or Sample Vouchers found in "${f.name}".`);
        }
        parsedItems = report.items;
        parsedGroups = report.stockGroups || [];
        primaryFormat = report.format;
        summaryNote = detectedTpl
          ? `Learned Tally Format (${detectedTpl.companyName || f.name}): ${detectedTpl.detectedLedgersSummary.join(" | ")}`
          : report.recommendationNote;
      }

      if (detectedTpl) {
        applySampleTemplateToState(detectedTpl);
        savePersistedTallySampleTemplate(detectedTpl);
      }

      // Preserve existing uploaded Stock Items when an XML upload (e.g. DayBook.xml) supplies only ledgers/format
      const finalItems =
        parsedItems.length === 0 && uploadedMasterItems.length > 0
          ? uploadedMasterItems
          : mode === "merge" && uploadedMasterItems.length > 0
            ? mergeTallyMasterCatalogs([uploadedMasterItems, parsedItems])
            : parsedItems;
      const finalFileNames =
        (mode === "merge" || parsedItems.length === 0) && masterFileNames.length > 0
          ? Array.from(new Set([...masterFileNames, ...fileNames]))
          : fileNames;
      const finalGroups = Array.from(
        new Set([
          ...masterStockGroups,
          ...parsedGroups,
          ...finalItems.map((i) => i.parentGroup).filter(Boolean),
        ])
      ).sort();
      const finalLedgers = Array.from(new Set([...masterLedgerNames, ...parsedLedgers])).sort();
      const finalVoucherTypes = Array.from(new Set([...masterVoucherTypes, ...parsedVoucherTypes])).sort();
      const nowIso = new Date().toISOString();

      setMasterLedgerNames(finalLedgers);
      setMasterVoucherTypes(finalVoucherTypes);
      setUploadedMasterItems(finalItems);
      setMasterFileNames(finalFileNames);
      setMasterStockGroups(finalGroups);
      setMasterSavedAt(nowIso);
      setStep1Done(true);
      setTallyMasterReport({
        format: primaryFormat,
        totalRowsScanned: finalItems.length,
        validNamedItems: finalItems.length,
        skippedBlankNames: 0,
        withHsnCount: finalItems.filter((i) => Boolean(i.hsnCode)).length,
        withGstCount: finalItems.length,
        withAltUnitCount: finalItems.filter((i) => Boolean(i.additionalUnit)).length,
        stockGroups: finalGroups,
        ledgers: finalLedgers,
        voucherTypes: finalVoucherTypes,
        recommendationNote: summaryNote || `Loaded ${finalItems.length.toLocaleString("en-IN")} Tally Stock Items.`,
        items: finalItems,
      });

      await savePersistedTallyMaster({
        items: finalItems,
        fileNames: finalFileNames,
        stockGroups: finalGroups,
        ledgers: finalLedgers,
        voucherTypes: finalVoucherTypes,
        step1Done: true,
        savedAtIso: nowIso,
      });

      const matched = applyMasterMatchToCurrentRows(finalItems);
      notifyOk(
        `Saved ${finalItems.length.toLocaleString("en-IN")} Stock Items & ${finalLedgers.length.toLocaleString("en-IN")} Tally Ledgers${detectedTpl ? ` + Format "${detectedTpl.companyName || detectedTpl.sourceFileName}"` : ""} (${finalFileNames.join(" + ")})${rows.length > 0 ? ` — Reused ${matched}/${rows.length} existing items` : ""} ✓`
      );
    } catch (err) {
      notifyErr(err instanceof Error ? err.message : "Failed to parse Tally Master file");
    } finally {
      setMasterBusy(false);
    }
  }

  function handleClearShipmentOnly() {
    pushEditSnapshot();
    setDraft(null);
    setRows([]);
    setFilesSummary([]);
    setMissingSignals([]);
    setUploadedFiles([]);
    setRoutePlaceInfo(null);
    setDocNo("");
    setInvoiceNo("");
    setTallyWizardStep(2);
    notifyOk(
      `Cleared current BOE/PL/Invoice — Excel Master (${effectiveTallyMaster.length.toLocaleString("en-IN")} items) remains saved in memory for your next upload ✓`
    );
  }

  async function handleTallySampleXmlUpload(fileList: FileList | null) {
    const file = fileList?.[0];
    if (!file || file.size === 0) return;
    notifyErr(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const decoded = decodeUploadedTextBytes(bytes);
      const parsed = parseTallySampleVoucherXml(decoded, file.name);
      if (!parsed) {
        throw new Error(`Could not detect a <VOUCHER> inside "${file.name}". Please upload an exported Tally Purchase or DayBook XML.`);
      }
      applySampleTemplateToState(parsed);
      savePersistedTallySampleTemplate(parsed);
      notifyOk(
        `Learned Tally Format from "${file.name}" (${parsed.companyName || "Open Company"}): ${parsed.detectedLedgersSummary.join(" | ")} ✓`
      );
    } catch (err) {
      notifyErr(err instanceof Error ? err.message : "Failed to parse Tally Sample Purchase XML");
    }
  }

  function handleClearSampleTemplate() {
    if (sampleTemplate?.companyName && tallyCompanyOverride === sampleTemplate.companyName) {
      setTallyCompanyOverride("");
    }
    setSampleTemplate(null);
    clearPersistedTallySampleTemplate();
    setVoucherTypeName("Purchase");
    setPurchaseLedgerName("IMPORT PURCHASE");
    setBcdLedgerName("BCD");
    setSwsLedgerName("SWS 10% NEW");
    setOtherCustomDutyLedgerName("CUSTOM DUTY OTHER");
    setDutyPayableLedgerName("DUTY PAYABLE");
    setIgstLedgerPrefix("INPUT IGST");
    setIgstRateLedgerMap({});
    setUseForexInTallyXml(true);
    setBaseCurrencySymbol("?");
    notifyOk("Cleared uploaded Tally Sample XML format ✓");
  }

  async function handleClearLocalTallyMaster() {
    setUploadedMasterItems([]);
    setMasterFileNames([]);
    setMasterSavedAt("");
    setStep1Done(false);
    setTallyMasterReport(null);
    setMasterSearchQuery("");
    setTallyWizardStep(1);
    await clearPersistedTallyMaster();
    notifyOk("Cleared saved Excel Stock Master from browser memory ✓");
  }

  const buildScopedTallyXml = useCallback(
    (xmlScope: "combined" | "masters_only" | "vouchers_only" = "combined") => {
      if (rows.length === 0) return "";
      const exRate = Number(exchangeRateStr || draft?.exchangeRate || 1) || 1;
      const cleanBuyerName = (consigneeName || currentEntity?.name || "Importer")
        .replace(/[\r\n]+/g, " ")
        .replace(/^DECLARANT\b[\s:.\-]*/i, "")
        .replace(/\s+/g, " ")
        .trim();
      return buildTallyImportPurchaseXml({
        companyName: tallyCompanyOverride.trim(),
        voucherTypeName: voucherTypeName.trim() || "Purchase",
        voucherDateIso:
          docDateIso || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
        invoiceNo: invoiceNo || docNo || "INV",
        boeNo: docNo || "",
        boeDateIso: docDateIso,
        portCode: portCode !== "NA" ? portCode : "",
        partyName: supplierName || draft?.partyName || "Overseas Supplier",
        supplierCountry: draft?.countryOfOrigin || "",
        createSupplierLedgerInXml,
        autoCreateRequiredLedgers,
        supplierParentGroup: "Sundry Creditors",
        buyerName: cleanBuyerName || "Importer",
        buyerGstin: userGstin,
        buyerAddress1: regAddr1,
        buyerAddress2: regAddr2,
        buyerStateName: indianPincodeToState(consigneePincode)?.stateName || "",
        buyerPincode: consigneePincode,
        currencyCode,
        exchangeRate: exRate,
        useForexAmounts: useForexInTallyXml,
        baseCurrencySymbol,
        purchaseLedgerName,
        igstLedgerPrefix,
        igstLedgersByRate: {
          ...(sampleTemplate?.igstLedgersByRate || {}),
          ...igstRateLedgerMap,
        },
        bcdLedgerName,
        swsLedgerName,
        otherCustomDutyLedgerName,
        fineInr: Number(fineOthValue) || 0,
        dutyPayableLedgerName,
        sampleTemplate,
        existingLedgerNames: masterLedgerNames,
        narration: `Import Purchase BOE ${docNo} | Inv ${invoiceNo || docNo} | ${currencyCode} @ ${exRate}`,
        xmlScope,
        lines: rows.map((r) => ({
          // Rule #22: Tally XML strictly emits verbatim `tally_original_name` when matched
          productName: (!r.createNewInXml && r.tallyOriginalName) ? r.tallyOriginalName : r.productName,
          productDesc: r.productDesc,
          hsnCode: r.hsnCode,
          quantity: r.quantity,
          qtyUnit: r.qtyUnit,
          altQty: r.altQty,
          altUnit: r.altUnit,
          altDenominator: 1,
          altConversion: 1,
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
    },
    [
      rows,
      exchangeRateStr,
      draft,
      consigneeName,
      currentEntity,
      tallyCompanyOverride,
      docDateIso,
      invoiceNo,
      docNo,
      portCode,
      supplierName,
      createSupplierLedgerInXml,
      autoCreateRequiredLedgers,
      useForexInTallyXml,
      baseCurrencySymbol,
      igstLedgerPrefix,
      userGstin,
      regAddr1,
      regAddr2,
      consigneePincode,
      currencyCode,
      purchaseLedgerName,
      voucherTypeName,
      bcdLedgerName,
      swsLedgerName,
      otherCustomDutyLedgerName,
      igstRateLedgerMap,
      dutyPayableLedgerName,
      fineOthValue,
      godownName,
      sampleTemplate,
      masterLedgerNames,
    ]
  );

  const activeIgstRates = useMemo(
    () =>
      Array.from(
        new Set(rows.map((r) => Number(r.igstRate || 0)).filter((n) => n > 0))
      ).sort((a, b) => a - b),
    [rows]
  );

  const knownPartyLedgers = useMemo(() => {
    const sampleParties = sampleTemplate?.partyLedgerNames || [];
    const fallbackParties = masterLedgerNames.filter(
      (n) => !/\b(igst|cgst|sgst|bcd|sws|duty\s*payable|import\s*purchase|round\s*off)\b/i.test(n)
    );
    return Array.from(new Set([...sampleParties, ...fallbackParties])).sort();
  }, [sampleTemplate, masterLedgerNames]);

  const partyLedgerMatch = useMemo(() => {
    const activeParty = (supplierName || draft?.partyName || "").trim();
    return matchTallyPartyLedgerName(activeParty, sampleTemplate?.partyLedgerNames || [], masterLedgerNames);
  }, [supplierName, draft, sampleTemplate, masterLedgerNames]);

  const tallyPostingPreview = useMemo(() => {
    if (rows.length === 0) {
      return {
        entries: [] as Array<{ role: string; ledgerName: string; side: "Dr" | "Cr"; amount: number }>,
        totalDr: 0,
        totalCr: 0,
        txnTotalInr: 0,
        taxableTotalInr: 0,
      };
    }
    let basicSum = 0;
    let bcdSum = 0;
    let swsSum = 0;
    let addlSum = 0;
    const igstMap = new Map<number, number>();
    for (const r of rows) {
      basicSum = Number((basicSum + Number(Number(r.basicAmountInr || r.assessableValueInr || 0).toFixed(2))).toFixed(2));
      bcdSum = Number((bcdSum + Number(Number(r.bcdAmountInr || 0).toFixed(2))).toFixed(2));
      swsSum = Number((swsSum + Number(Number(r.swsAmountInr || 0).toFixed(2))).toFixed(2));
      addlSum = Number((addlSum + Number((Number(r.caidcAmountInr || 0) + Number(r.otherCustomDutyInr || 0)).toFixed(2))).toFixed(2));
      const rate = Number(r.igstRate || 0);
      const lineIgst = Number(((Number(r.taxableAmount || 0) * rate) / 100).toFixed(2));
      igstMap.set(rate, Number(((igstMap.get(rate) || 0) + lineIgst).toFixed(2)));
    }
    const entries: Array<{ role: string; ledgerName: string; side: "Dr" | "Cr"; amount: number }> = [
      { role: "Inventory Purchase (Txn Value)", ledgerName: purchaseLedgerName || "IMPORT PURCHASE", side: "Dr", amount: basicSum },
      { role: "Overseas Supplier (Txn Value)", ledgerName: supplierName || draft?.partyName || "Overseas Supplier", side: "Cr", amount: basicSum },
    ];
    let igstTotal = 0;
    let taxableTotal = 0;
    for (const r of rows) {
      taxableTotal = Number((taxableTotal + Number(Number(r.taxableAmount || 0).toFixed(2))).toFixed(2));
    }
    for (const [rate, amt] of Array.from(igstMap.entries()).sort((a, b) => a[0] - b[0])) {
      if (amt <= 0) continue;
      igstTotal = Number((igstTotal + amt).toFixed(2));
      const nm =
        igstRateLedgerMap[String(rate)] ||
        sampleTemplate?.igstLedgersByRate?.[String(rate)] ||
        `${igstLedgerPrefix || "INPUT IGST"} ${rate}%`;
      entries.push({ role: `IGST @ ${rate}% (on Taxable)`, ledgerName: nm, side: "Dr", amount: amt });
    }
    const fineSum = Number(Math.max(0, Number(fineOthValue) || 0).toFixed(2));
    if (bcdSum > 0) entries.push({ role: "Basic Customs Duty", ledgerName: bcdLedgerName || "BCD", side: "Dr", amount: bcdSum });
    if (swsSum > 0) entries.push({ role: "Social Welfare Surcharge", ledgerName: swsLedgerName || "SWS", side: "Dr", amount: swsSum });
    if (addlSum > 0) entries.push({ role: "CAIDC / Other Customs Duty", ledgerName: otherCustomDutyLedgerName || "CUSTOM DUTY OTHER", side: "Dr", amount: addlSum });
    if (fineSum > 0) entries.push({ role: "Customs Fine / Interest / Penalty", ledgerName: "Fine", side: "Dr", amount: fineSum });
    const dutyPayTotal = Number((bcdSum + swsSum + addlSum + fineSum + igstTotal).toFixed(2));
    if (dutyPayTotal > 0) entries.push({ role: "Customs Duty Payable", ledgerName: dutyPayableLedgerName || "DUTY PAYABLE", side: "Cr", amount: dutyPayTotal });
    const totalDr = Number(entries.filter((e) => e.side === "Dr").reduce((s, e) => s + e.amount, 0).toFixed(2));
    const totalCr = Number(entries.filter((e) => e.side === "Cr").reduce((s, e) => s + e.amount, 0).toFixed(2));
    return { entries, totalDr, totalCr, txnTotalInr: basicSum, taxableTotalInr: taxableTotal };
  }, [
    rows,
    purchaseLedgerName,
    supplierName,
    draft,
    igstRateLedgerMap,
    sampleTemplate,
    igstLedgerPrefix,
    bcdLedgerName,
    swsLedgerName,
    otherCustomDutyLedgerName,
    dutyPayableLedgerName,
    fineOthValue,
  ]);

  const tallyXmlString = useMemo(
    () => buildScopedTallyXml("combined"),
    [buildScopedTallyXml]
  );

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
      docDateIso:
        docDateIso || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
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
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notifyOk(
      `Downloaded TALLY_V1_SHEET2_${safeBoE}.xlsx (Sheet1 Summary + Sheet2 Exact 24-Column Format) ✓`
    );
  }

  async function syncCreatedItemsIntoPersistedMaster(createdRows: EditableEwayRow[]) {
    if (createdRows.length === 0) return 0;
    const newCandidates: TallyMasterStockCandidate[] = createdRows.map((r, idx) => {
      const uom = (r.qtyUnit || "PCS").toUpperCase();
      const rawAlt = (r.altUnit || "").toUpperCase();
      const effAlt =
        rawAlt === "NONE" || rawAlt === "NOT APPLICABLE"
          ? ""
          : rawAlt || (uom !== "KGS" ? "KGS" : "");
      return {
        id: `xml-created-${Date.now()}-${idx}`,
        name: r.productName.trim(),
        parentGroup: (r.stockGroupParent || "Check").trim() || "Check",
        baseUnit: uom,
        additionalUnit: effAlt === uom ? "" : effAlt,
        hsnCode: (r.hsnCode || "").replace(/\D/g, "").slice(0, 8),
        gstRate: typeof r.igstRate === "number" && Number.isFinite(r.igstRate) ? r.igstRate : 0,
      };
    });

    const baseCatalog = uploadedMasterItems.length > 0 ? uploadedMasterItems : effectiveTallyMaster;
    const beforeCount = baseCatalog.length;
    const merged = mergeTallyMasterCatalogs([baseCatalog, newCandidates]);
    const addedCount = Math.max(0, merged.length - beforeCount);
    const nextGroups = Array.from(
      new Set([...masterStockGroups, ...merged.map((i) => i.parentGroup).filter(Boolean)])
    ).sort();
    const nextFileNames =
      masterFileNames.length > 0 ? masterFileNames : ["Session XML Created Items"];
    const nowIso = new Date().toISOString();

    setUploadedMasterItems(merged);
    setMasterFileNames(nextFileNames);
    setMasterStockGroups(nextGroups);
    setMasterSavedAt(nowIso);
    setStep1Done(true);
    setTallyMasterReport({
      format: tallyMasterReport?.format || "EXCEL_LIST_OF_ITEMS",
      totalRowsScanned: merged.length,
      validNamedItems: merged.length,
      skippedBlankNames: 0,
      withHsnCount: merged.filter((i) => Boolean(i.hsnCode)).length,
      withGstCount: merged.length,
      withAltUnitCount: merged.filter((i) => Boolean(i.additionalUnit)).length,
      stockGroups: nextGroups,
      recommendationNote: `Master updated with ${addedCount} newly created item(s) — total ${merged.length.toLocaleString("en-IN")} saved items.`,
      items: merged,
    });

    await savePersistedTallyMaster({
      items: merged,
      fileNames: nextFileNames,
      stockGroups: nextGroups,
      ledgers: masterLedgerNames,
      voucherTypes: masterVoucherTypes,
      step1Done: true,
      savedAtIso: nowIso,
    });
    return addedCount;
  }

  function handleDownloadUpdatedMasterCsv() {
    if (effectiveTallyMaster.length === 0) return;
    const esc = csvSafeCell;
    const header = ["$Name", "Parent", "BaseUnits", "AdditionalUnits", "HSNCode", "GSTRate"].map(esc).join(",");
    const lines = effectiveTallyMaster.map((it) =>
      [it.name, it.parentGroup, it.baseUnit, it.additionalUnit || "", it.hsnCode || "", it.gstRate]
        .map(esc)
        .join(",")
    );
    const blob = new Blob(["\uFEFF" + [header, ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `UPDATED_TALLY_STOCK_MASTER_${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notifyOk(`Downloaded Updated Master CSV (${effectiveTallyMaster.length.toLocaleString("en-IN")} items) ✓`);
  }

  function handleDownloadTallyXml() {
    if (!tallyXmlString) return;
    const blob = new Blob([tallyXmlString], { type: "application/xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeBoE = (docNo || invoiceNo || "BOE").replace(/[^A-Za-z0-9_-]/g, "_");
    a.href = url;
    a.download = `TALLY_IMPORT_PURCHASE_${safeBoE}.xml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    const createdRows = rows.filter((r) => r.createNewInXml && r.productName.trim());
    const newCount = new Set(
      createdRows.map((r) => r.productName.trim().toUpperCase())
    ).size;
    const reusedCount = rows.filter((r) => !r.createNewInXml).length;

    if (createdRows.length > 0) {
      void syncCreatedItemsIntoPersistedMaster(createdRows).then((addedCount) => {
        notifyOk(
          `Downloaded TALLY_IMPORT_PURCHASE_${safeBoE}.xml (${reusedCount} reused, ${newCount} new <STOCKITEM> created & ${addedCount} saved to Master for future BOEs) ✓`
        );
      });
    } else {
      notifyOk(
        `Downloaded TALLY_IMPORT_PURCHASE_${safeBoE}.xml (${reusedCount} existing items reused, 0 duplicates) ✓`
      );
    }
  }

  function handleDownloadScopedTallyXml(scope: "masters_only" | "vouchers_only") {
    const content = buildScopedTallyXml(scope);
    if (!content) return;
    const blob = new Blob([content], { type: "application/xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeBoE = (docNo || invoiceNo || "BOE").replace(/[^A-Za-z0-9_-]/g, "_");
    const tag = scope === "masters_only" ? "MASTERS" : "VOUCHER_ONLY";
    a.href = url;
    a.download = `TALLY_${tag}_${safeBoE}.xml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);

    const createdRows = rows.filter((r) => r.createNewInXml && r.productName.trim());
    if (scope === "masters_only" && createdRows.length > 0) {
      void syncCreatedItemsIntoPersistedMaster(createdRows).then((addedCount) => {
        notifyOk(
          `Downloaded Masters-Only XML (${createdRows.length} new <STOCKITEM> & ${addedCount} saved to Master — import via Alt+O → Masters) ✓`
        );
      });
      return;
    }

    notifyOk(
      scope === "masters_only"
        ? `Downloaded Masters-Only XML (Import via Tally → Alt+O → Masters) ✓`
        : `Downloaded Voucher-Only XML (Import via Tally → Alt+O → Transactions) ✓`
    );
  }

  function handleDownloadBothXmlAndJson() {
    if (!tallyXmlString && !jsonString) return;
    if (tallyXmlString) handleDownloadTallyXml();
    if (jsonString) {
      setTimeout(() => {
        handleDownloadJson();
      }, 180);
    }
    notifyOk("Downloaded BOTH Tally Import Purchase XML + NIC E-Way Bill JSON ✓");
  }

  function handleDownloadCalcCsv() {
    if (rows.length === 0) return;
    const esc = csvSafeCell;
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
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notifyOk(`Downloaded BOE_TAX_CALC_SHEET_${safeBoE}.csv (Excel Verification Sheet) ✓`);
  }

  function handleSendToPurchaseStudio() {
    if (!draft || !onOpenCreatePurchaseWithBundle) return;
    const exRate = Number(exchangeRateStr || draft.exchangeRate || 1) || 1;
    const cur = (currencyCode || draft.currencyCode || "USD").toUpperCase();
    const updatedLines = rows.map((r, idx) => {
      const origLine = draft.lines[idx];
      const qty = Number(r.quantity || 0) || 1;
      const basicInr = Number((r.basicAmountInr || (cur !== "INR" ? r.amountForex * exRate : r.taxableAmount) || 0).toFixed(2));
      const amtFx = Number((r.amountForex || (cur !== "INR" && exRate > 0 ? basicInr / exRate : basicInr) || 0).toFixed(4));
      const rateFx = Number((r.rateForex || (qty > 0 ? amtFx / qty : 0)).toFixed(6));
      const bcd = Number((r.bcdAmountInr || 0).toFixed(2));
      const sws = Number((r.swsAmountInr || 0).toFixed(2));
      const caidc = Number((r.caidcAmountInr || 0).toFixed(2));
      const otherDuty = Number((r.otherCustomDutyInr || 0).toFixed(2));
      const igstAmt = Number(((Number(r.taxableAmount || 0) * Number(r.igstRate || 0)) / 100).toFixed(2));
      return {
        itemName: r.productName || r.productDesc || origLine?.itemName || "Imported Item",
        hsnCode: (r.hsnCode || origLine?.hsnCode || "").replace(/\D/g, "").slice(0, 8),
        qty,
        unit: (r.qtyUnit || origLine?.unit || "PCS").toUpperCase(),
        altQty: Number(r.altQty || origLine?.altQty || 0),
        altUnit: (r.altUnit || origLine?.altUnit || "").replace(/^NONE$/i, ""),
        rateForex: rateFx,
        rateInr: qty > 0 ? Number((basicInr / qty).toFixed(4)) : 0,
        amountForex: amtFx,
        basicAmountInr: basicInr,
        assessableValueInr: Number((r.assessableValueInr || Math.max(0, r.taxableAmount - bcd - sws - caidc - otherDuty)).toFixed(2)),
        bcdAmountInr: bcd,
        swsAmountInr: sws,
        caidcAmountInr: caidc,
        otherCustomDutyInr: otherDuty,
        hasExplicitBoeDuties: origLine?.hasExplicitBoeDuties ?? (bcd > 0 || sws > 0 || caidc > 0 || igstAmt > 0),
        customDutyPct: Number(r.bcdRate ?? origLine?.customDutyPct ?? 0),
        gstRate: Number(r.igstRate ?? origLine?.gstRate ?? 0),
        gstAmountInr: igstAmt,
        godownName: r.godownName || godownName || origLine?.godownName || "Main Location",
        rateUnitCode: (r.qtyUnit || origLine?.rateUnitCode || "PCS").toUpperCase(),
      };
    });
    const sumForex = Number(updatedLines.reduce((s, l) => s + l.amountForex, 0).toFixed(4));
    const sumBasicInr = Number(updatedLines.reduce((s, l) => s + l.basicAmountInr, 0).toFixed(2));
    const sumAvInr = Number(updatedLines.reduce((s, l) => s + l.assessableValueInr, 0).toFixed(2));
    const sumBcd = Number(updatedLines.reduce((s, l) => s + l.bcdAmountInr, 0).toFixed(2));
    const sumSws = Number(updatedLines.reduce((s, l) => s + l.swsAmountInr, 0).toFixed(2));
    const sumCaidc = Number(updatedLines.reduce((s, l) => s + (l.caidcAmountInr || 0) + (l.otherCustomDutyInr || 0), 0).toFixed(2));
    const sumIgst = Number(updatedLines.reduce((s, l) => s + l.gstAmountInr, 0).toFixed(2));
    const igstMap = new Map<number, number>();
    for (const l of updatedLines) {
      if (l.gstAmountInr > 0) igstMap.set(l.gstRate, Number(((igstMap.get(l.gstRate) || 0) + l.gstAmountInr).toFixed(2)));
    }
    const enrichedDraft: ContainerBundleDraft = {
      ...draft,
      invoiceNo: invoiceNo || draft.invoiceNo,
      currencyCode: cur,
      exchangeRate: exRate,
      cbicRate: exRate,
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
      totalForex: sumForex,
      totalBasicInr: sumBasicInr,
      totalAssessableInr: sumAvInr,
      bcdInr: sumBcd,
      swsInr: sumSws,
      caidcOrOtherDutyInr: sumCaidc,
      totalCustomDutyInr: Number((sumBcd + sumSws + sumCaidc).toFixed(2)),
      totalIgstInr: sumIgst,
      igstBreakdownByRate: Array.from(igstMap.entries()).sort((a, b) => b[0] - a[0]).map(([gstRate, igstAmount]) => ({ gstRate, igstAmount })),
      lines: updatedLines,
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

  const tallyMasterMergeInputRef = useRef<HTMLInputElement | null>(null);
  const activeBill = ewayPayload?.billLists?.[0] ?? null;

  const filteredMasterPreview = useMemo(() => {
    const q = masterSearchQuery.trim().toLowerCase();
    const list = effectiveTallyMaster;
    if (!q) return list.slice(0, 40);
    return list
      .filter(
        (it) =>
          it.name.toLowerCase().includes(q) ||
          it.hsnCode.toLowerCase().includes(q) ||
          it.parentGroup.toLowerCase().includes(q)
      )
      .slice(0, 60);
  }, [effectiveTallyMaster, masterSearchQuery]);

  const xmlNewStockItemsCount = useMemo(
    () =>
      new Set(
        rows.filter((r) => r.createNewInXml).map((r) => r.productName.trim().toUpperCase())
      ).size,
    [rows]
  );

  const xmlReusedCount = useMemo(
    () => rows.filter((r) => !r.createNewInXml).length,
    [rows]
  );

  const basicLedgerVerification = useMemo(() => {
    const knownSet = new Set(
      masterLedgerNames.map((s) => s.trim().toUpperCase()).filter(Boolean)
    );
    const partyVal = (supplierName || draft?.partyName || "").trim();
    const partyInTally = Boolean(partyVal && knownSet.has(partyVal.toUpperCase()));
    const hasBcd = rows.some((r) => Number(r.bcdAmountInr || 0) > 0);
    const hasSws = rows.some((r) => Number(r.swsAmountInr || 0) > 0);
    const hasAddl = rows.some((r) => Number(r.caidcAmountInr || 0) + Number(r.otherCustomDutyInr || 0) > 0);
    const hasAnyDuty = hasBcd || hasSws || hasAddl || activeIgstRates.length > 0;

    const checks: Array<{ key: string; role: string; name: string; inTally: boolean; rate?: number }> = [
      {
        key: "purchase",
        role: "Purchase Ledger",
        name: purchaseLedgerName.trim() || "IMPORT PURCHASE",
        inTally: knownSet.has((purchaseLedgerName.trim() || "IMPORT PURCHASE").toUpperCase()),
      },
    ];
    for (const rate of activeIgstRates) {
      const nm =
        (
          igstRateLedgerMap[String(rate)] ??
          sampleTemplate?.igstLedgersByRate?.[String(rate)] ??
          `${igstLedgerPrefix || "INPUT IGST"} ${rate}%`
        ).trim() || `INPUT IGST ${rate}%`;
      checks.push({
        key: `igst-${rate}`,
        role: `IGST @ ${rate}% Charge Ledger`,
        name: nm,
        inTally: knownSet.has(nm.toUpperCase()),
        rate,
      });
    }
    if (hasBcd) {
      const nm = bcdLedgerName.trim() || "BCD";
      checks.push({ key: "bcd", role: "BCD Ledger", name: nm, inTally: knownSet.has(nm.toUpperCase()) });
    }
    if (hasSws) {
      const nm = swsLedgerName.trim() || "SWS 10% NEW";
      checks.push({ key: "sws", role: "SWS Ledger", name: nm, inTally: knownSet.has(nm.toUpperCase()) });
    }
    if (hasAddl) {
      const nm = otherCustomDutyLedgerName.trim() || "CUSTOM DUTY OTHER";
      checks.push({ key: "addl", role: "Other Duty Ledger", name: nm, inTally: knownSet.has(nm.toUpperCase()) });
    }
    if (hasAnyDuty) {
      const nm = dutyPayableLedgerName.trim() || "DUTY PAYABLE";
      checks.push({ key: "payable", role: "Duty Payable Ledger", name: nm, inTally: knownSet.has(nm.toUpperCase()) });
    }

    const missingTaxAndDuty = checks.filter((c) => !c.inTally);
    const missingLedgersForMaster =
      (partyVal && !partyInTally && createSupplierLedgerInXml ? 1 : 0) +
      (autoCreateRequiredLedgers ? missingTaxAndDuty.length : 0);
    const masterXmlRequired = xmlNewStockItemsCount > 0 || missingLedgersForMaster > 0;
    const needsBasicConfirm =
      rows.length > 0 && (!partyVal || (knownSet.size > 0 && (!partyInTally || missingTaxAndDuty.length > 0)));

    return {
      knownLedgerCount: knownSet.size,
      partyVal,
      partyInTally,
      checks,
      missingTaxAndDuty,
      missingLedgersForMaster,
      masterXmlRequired,
      needsBasicConfirm,
    };
  }, [
    masterLedgerNames,
    supplierName,
    draft,
    rows,
    activeIgstRates,
    purchaseLedgerName,
    igstRateLedgerMap,
    sampleTemplate,
    igstLedgerPrefix,
    bcdLedgerName,
    swsLedgerName,
    otherCustomDutyLedgerName,
    dutyPayableLedgerName,
    createSupplierLedgerInXml,
    autoCreateRequiredLedgers,
    xmlNewStockItemsCount,
  ]);

  return (
    <div className="space-y-4">
      {/* Shared Hidden Inputs for Container Docs & Tally Excel Masters */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.xlsx,.xlsm,.xls,.csv,.json"
        onChange={(e) => {
          void handleBundleUpload(e.target.files);
          e.target.value = "";
        }}
        className="hidden"
      />
      <input
        ref={tallyMasterInputRef}
        type="file"
        multiple
        accept=".xlsx,.xlsm,.xls,.csv,.txt,.tsv,.xml"
        className="hidden"
        onChange={(e) => {
          void handleTallyMasterFileUpload(e.target.files, "replace");
          e.target.value = "";
        }}
      />
      <input
        ref={tallyMasterMergeInputRef}
        type="file"
        multiple
        accept=".xlsx,.xlsm,.xls,.csv,.txt,.tsv,.xml"
        className="hidden"
        onChange={(e) => {
          void handleTallyMasterFileUpload(e.target.files, "merge");
          e.target.value = "";
        }}
      />
      <input
        ref={tallySampleInputRef}
        type="file"
        accept=".xml"
        className="hidden"
        onChange={(e) => {
          void handleTallySampleXmlUpload(e.target.files);
          e.target.value = "";
        }}
      />
      <datalist id="tally-excel-groups-list">
        {masterStockGroups.map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
      <datalist id="tally-known-ledgers-list">
        {masterLedgerNames.map((nm) => (
          <option key={nm} value={nm} />
        ))}
      </datalist>
      <datalist id="tally-known-party-ledgers-list">
        {knownPartyLedgers.map((nm) => (
          <option key={nm} value={nm} />
        ))}
      </datalist>
      <datalist id="tally-known-vchtypes-list">
        {masterVoucherTypes.map((vt) => (
          <option key={vt} value={vt} />
        ))}
      </datalist>

      {/* Utilities Hub Banner */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-11 w-11 rounded-xl bg-[#4c3cce] text-white flex items-center justify-center shrink-0 shadow-sm">
            <Wrench className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-slate-900">
                {publicMode
                  ? activeTool === "tally_xml"
                    ? "Free Public Utility — Tally XML + Excel Master"
                    : activeTool === "tds_working"
                      ? "Free Public Utility — TDS Working (Challan 281 & FVU)"
                      : "Free Public Utility — Make Your JSON (Bill of Entry)"
                  : "Accountant Utilities Workspace"}
              </h2>
              <span className="rounded-full bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                {publicMode
                  ? activeTool === "tally_xml"
                    ? "NO LOGIN REQUIRED • TALLY XML + EXCEL"
                    : activeTool === "tds_working"
                      ? "NO LOGIN REQUIRED • CSI / FVU / RPU"
                      : "NO LOGIN REQUIRED • NIC v1.0.0621"
                  : "UTILITIES HUB"}
              </span>
            </div>
            <p className="text-xs text-slate-600 mt-0.5">
              {activeTool === "tally_xml" ? (
                <>
                  Sync your Tally Stock &amp; Ledger Master Excel/XML once, then upload BOE, Commercial Invoice &amp; Packing List PDFs to generate clean import-ready{" "}
                  <code className="font-mono bg-slate-100 px-1 rounded">Tally Import XML</code>.
                </>
              ) : activeTool === "tds_working" ? (
                <>
                  Upload TDS registers and Challan 281 / CSI files to verify PAN/206AA rates, calculate Sec 201(1A) interest, and export FVU/RPU-ready{" "}
                  <code className="font-mono bg-slate-100 px-1 rounded">24Q / 26Q / 27Q / 27EQ</code> working sheets.
                </>
              ) : (
                <>
                  Upload BOE PDF + Commercial Invoice PDF + Packing List PDF → auto-process Purchaser &amp; Seller profiles, fill any missing transport details in one tab, and download portal-ready{" "}
                  <code className="font-mono bg-slate-100 px-1 rounded">EWAY_BILL.json (v1.0.0621)</code>.
                </>
              )}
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
            onClick={() => setActiveTool("tally_xml")}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition shadow-sm ${
              activeTool === "tally_xml"
                ? "bg-violet-700 text-white"
                : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            }`}
          >
            <FileCode2 className="h-4 w-4" />
            2. Tally XML + Excel Master (1→5)
            {effectiveTallyMaster.length > 0 && (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-mono ${
                  activeTool === "tally_xml" ? "bg-white/20 text-white" : "bg-violet-100 text-violet-800"
                }`}
              >
                {effectiveTallyMaster.length.toLocaleString("en-IN")}
              </span>
            )}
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
            3. TDS Working (Challan 281, CSI &amp; FVU/RPU)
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
              <button
                type="button"
                disabled={masterBusy}
                onClick={() => tallyMasterInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-violet-300 bg-violet-50 px-3.5 py-2.5 text-xs font-bold text-violet-900 hover:bg-violet-100 disabled:opacity-60"
              >
                <Database className="h-4 w-4" />
                {effectiveTallyMaster.length > 0
                  ? `Excel/Tally Master (${effectiveTallyMaster.length.toLocaleString("en-IN")})`
                  : "Upload Excel/Tally Master (.xlsx/.csv/.xml)"}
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
                  <button
                    type="button"
                    onClick={handleDownloadBothXmlAndJson}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-slate-800"
                  >
                    <Download className="h-4 w-4" />
                    Both (XML + JSON)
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
                          {extractPanFromGstin(userGstin) ? `PAN: ${extractPanFromGstin(userGstin)} • ` : ""}
                          State: {String(toStateCode).padStart(2, "0")}
                        </span>
                      </span>
                      <input
                        value={userGstin}
                        placeholder="e.g. 27AAACA0000A1Z5"
                        onChange={(e) => {
                          const g = e.target.value.toUpperCase();
                          setUserGstin(g);
                          const gstSt = Number(g.slice(0, 2));
                          if (/^[0-9]{2}/.test(g) && gstSt >= 1 && gstSt <= 38) {
                            setToStateCode(gstSt);
                            const nextShipDiff = isShipAddressDifferent({ billState: gstSt });
                            setTransType(computeNextTransType(dispatchCustomEdited, nextShipDiff));
                          }
                        }}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono font-bold uppercase"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-bold text-slate-700">Purchaser Trade Name (toTrdName)*</span>
                      <input
                        value={consigneeName}
                        placeholder="e.g. Demo Importer Pvt Ltd"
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
                      </span>
                      <input
                        value={transporterId}
                        placeholder="e.g. 27AAACT0000T1Z5"
                        onChange={(e) => setTransporterId(e.target.value.toUpperCase())}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-bold text-slate-700">Transporter Name</span>
                      <input
                        value={transporterName}
                        placeholder="e.g. Demo Logistics Pvt Ltd"
                        onChange={(e) => setTransporterName(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2"
                      />
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1">
                        <span className="font-bold text-slate-700">
                        {transporterId.trim() ? "Vehicle No. (Optional — Trans ID given ✓)" : "Vehicle No. (Optional if Trans ID given)"}
                      </span>
                        <input
                          value={vehicleNo}
                          placeholder={transporterId.trim() ? "Leave blank (Part-A Only)" : "e.g. DL1GC1234"}
                          onChange={(e) => setVehicleNo(e.target.value.toUpperCase())}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase"
                        />
                        {transporterId.trim() && !vehicleNo.trim() && (
                          <span className="block text-[10px] font-semibold text-emerald-700">
                            Part-A Only ✓ — Vehicle No. not required with Transporter ID
                          </span>
                        )}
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
                          <option value={0}>♦ Not Applicable (Part-A Only — Trans ID)</option>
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
                    <label className="space-y-1 md:col-span-3">
                      <span className="font-bold text-slate-700 flex items-center justify-between">
                        <span>Transaction / Supply Sub-Type (Auto-Updates When Address / PIN Changes)</span>
                        <span className="text-[10px] font-mono text-[#4c3cce]">
                          transType={transType} • supplyType=I (Import)
                        </span>
                      </span>
                      <select
                        value={transType}
                        onChange={(e) => handleTransTypeChange(Number(e.target.value) as 1 | 2 | 3 | 4)}
                        className="w-full rounded-lg border border-indigo-300 bg-indigo-50/70 px-3 py-2 font-bold text-[#4c3cce]"
                      >
                        <option value={1}>1 - Regular (Port Dispatch + Registered Address = Ship To)</option>
                        <option value={2}>2 - Bill To - Ship To (Separate Delivery Address / State)</option>
                        <option value={3}>3 - Bill From - Dispatch From (Custom Dispatch Address)</option>
                        <option value={4}>4 - Combination of 2 &amp; 3 (Custom Dispatch + Separate Ship To)</option>
                      </select>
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
                            onChange={(e) => handleDispatchFieldEdit({ stateCode: Number(e.target.value) || 8 })}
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
                            onChange={(e) => handleDispatchFieldEdit({ place: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                          />
                        </label>
                      </div>
                      <label className="block space-y-0.5">
                        <span className="text-[10px] font-semibold text-slate-500">Dispatch Address Line 1 (fromAddr1)</span>
                        <input
                          value={fromAddr1}
                          onChange={(e) => handleDispatchFieldEdit({ addr1: e.target.value })}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                        />
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-0.5">
                          <span className="text-[10px] font-semibold text-slate-500">Dispatch Address Line 2 (fromAddr2)</span>
                          <input
                            value={fromAddr2}
                            onChange={(e) => handleDispatchFieldEdit({ addr2: e.target.value })}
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
                                  const nextShipDiff = isShipAddressDifferent({ billState: gstSt });
                                  setTransType(computeNextTransType(dispatchCustomEdited, nextShipDiff));
                                }
                              }}
                              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                            />
                          </label>
                          <label className="space-y-0.5">
                            <span className="text-[10px] font-semibold text-slate-500">Registered State</span>
                            <select
                              value={String(toStateCode).padStart(2, "0")}
                              onChange={(e) => {
                                const nextSt = Number(e.target.value) || 7;
                                setToStateCode(nextSt);
                                const nextShipDiff = isShipAddressDifferent({ billState: nextSt });
                                setTransType(computeNextTransType(dispatchCustomEdited, nextShipDiff));
                              }}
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
                            B. Ship To — Delivery Location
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
                              onChange={(e) => handleShipAddressEdit({ stateCode: Number(e.target.value) || 7 })}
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
                            onChange={(e) => handleShipAddressEdit({ addr1: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                          />
                        </label>
                        <div className="grid grid-cols-2 gap-2">
                          <label className="space-y-0.5">
                            <span className="text-[10px] font-semibold text-slate-600">Ship-To Line 2 (toAddr2)</span>
                            <input
                              value={consigneeAddr2}
                              onChange={(e) => handleShipAddressEdit({ addr2: e.target.value })}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                            />
                          </label>
                          <label className="space-y-0.5">
                            <span className="text-[10px] font-semibold text-slate-600">Delivery City (toPlace)</span>
                            <input
                              value={consigneePlace}
                              onChange={(e) => handleShipAddressEdit({ place: e.target.value })}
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
                          {tallyMasterReport.skippedBlankNames > 0 ? ` • ${tallyMasterReport.skippedBlankNames} blank rows skipped` : ""}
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
                          {validation?.ok ? `ALL ${validation.checks.length} CHECKS PASSED — READY FOR PORTAL UPLOAD` : "CHECK WARNINGS BELOW"}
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
                    <button
                      type="button"
                      onClick={handleDownloadBothXmlAndJson}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:bg-slate-800"
                    >
                      <Download className="h-4 w-4" />
                      Both (XML + JSON)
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

      {activeTool === "tally_xml" && (
        <div className="space-y-4">
          {/* Guided 5-Step Progress Bar */}
          <div className="bg-white border border-violet-200 rounded-2xl p-4 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <FileCode2 className="h-4 w-4 text-violet-700" />
                  Tally Import Purchase XML Generator (Excel Master → BOE + Packing List + Invoice → XML / JSON / Both)
                </h3>
                <p className="text-[11px] text-slate-600">
                  Step 1 Excel Master stays saved in browser memory permanently until you click <strong>Clear Master</strong> — upload unlimited BOE, Packing List &amp; Invoice shipments cleanly.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {effectiveTallyMaster.length > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-800">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Step 1 Saved: {effectiveTallyMaster.length.toLocaleString("en-IN")} Tally Items
                  </span>
                )}
                {draft && (
                  <button
                    type="button"
                    onClick={handleClearShipmentOnly}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                  >
                    <RefreshCw className="h-3 w-3" /> Next Shipment (Keep Excel)
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              {[
                {
                  step: 1 as const,
                  title: "1. Master Excel + Sample XML",
                  sub:
                    effectiveTallyMaster.length > 0 && sampleTemplate
                      ? `${effectiveTallyMaster.length.toLocaleString("en-IN")} items • ${sampleTemplate.detectedCurrencyCode || "USD"} (${sampleTemplate.foreignCurrencySymbol || "$"})`
                      : effectiveTallyMaster.length > 0
                        ? `${effectiveTallyMaster.length.toLocaleString("en-IN")} items saved`
                        : sampleTemplate
                          ? `Format: ${sampleTemplate.sourceFileName}`
                          : "Excel + Last Txn XML",
                  done: (effectiveTallyMaster.length > 0 && step1Done) || Boolean(sampleTemplate),
                },
                {
                  step: 2 as const,
                  title: "2. BOE + PL + Invoice",
                  sub: draft ? `BOE ${docNo || invoiceNo || "Ready"}` : "Upload 3 PDFs / Bundle",
                  done: Boolean(draft),
                },
                {
                  step: 3 as const,
                  title: "3. Match / New Items",
                  sub: rows.length > 0 ? `${xmlReusedCount} match • ${xmlNewStockItemsCount} new` : "Alt Unit Default: KGS",
                  done: rows.length > 0,
                },
                {
                  step: 4 as const,
                  title: "4. Purchase & Ledgers",
                  sub: draft ? `${currencyCode} @ ${exchangeRateStr}` : "BCD, SWS, IGST, Supplier",
                  done: Boolean(draft && (supplierName || draft.partyName)),
                },
                {
                  step: 5 as const,
                  title: "5. Download XML / JSON",
                  sub: rows.length > 0 ? "XML, JSON, or Both" : "Generate Tally Import XML",
                  done: Boolean(tallyXmlString),
                },
              ].map((s) => (
                <button
                  key={s.step}
                  type="button"
                  onClick={() => setTallyWizardStep(s.step)}
                  className={`rounded-xl border p-2.5 text-left transition ${
                    tallyWizardStep === s.step
                      ? "border-violet-600 bg-violet-50 ring-2 ring-violet-200"
                      : s.done
                        ? "border-emerald-200 bg-emerald-50/50 hover:bg-emerald-50"
                        : "border-slate-200 bg-slate-50/60 hover:bg-slate-100"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-slate-900">
                    <span>{s.title}</span>
                    {s.done && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />}
                  </div>
                  <div className="text-[10px] text-slate-600 truncate mt-0.5">{s.sub}</div>
                </button>
              ))}
            </div>
          </div>

          {/* STEP 1: Upload Excel Master Sheets & Make Done (Persistent until Clear) */}
          {tallyWizardStep === 1 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h4 className="text-sm font-bold text-slate-900">
                    Step 1: Setup — Tally Stock Master (<code className="font-mono">.xlsx</code>) &amp; Voucher Export (<code className="font-mono">.xml</code>)
                  </h4>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Select your Tally Stock Master Excel (<code className="bg-slate-100 px-1 rounded">.xlsx</code>) and Ledger/Voucher XML exports (<code className="bg-slate-100 px-1 rounded">.xml</code>) together (or upload separately in 1A and 1B) to sync Stock Items, Party names, GST ledgers, Units, and Multi-Currency rates.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {effectiveTallyMaster.length > 0 && (
                    <button
                      type="button"
                      onClick={handleDownloadUpdatedMasterCsv}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                    >
                      <Download className="h-3.5 w-3.5" /> Download Updated Master (.csv)
                    </button>
                  )}
                  {effectiveTallyMaster.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleClearLocalTallyMaster()}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-100"
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> Clear Master
                    </button>
                  )}
                </div>
              </div>

              <div className="border-2 border-dashed border-violet-300 rounded-xl p-5 bg-violet-50/30 text-center space-y-3">
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    disabled={masterBusy}
                    onClick={() => tallyMasterInputRef.current?.click()}
                    className="inline-flex items-center gap-2 rounded-xl bg-violet-700 px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-violet-800 disabled:opacity-60"
                  >
                    {masterBusy ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                    {masterBusy
                      ? "Parsing Excel Master..."
                      : effectiveTallyMaster.length > 0
                        ? "Replace with New Excel Sheet(s)"
                        : "Upload Excel Master Sheet(s) (.xlsx / .csv / .xml)"}
                  </button>
                  {effectiveTallyMaster.length > 0 && (
                    <button
                      type="button"
                      disabled={masterBusy}
                      onClick={() => tallyMasterMergeInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-violet-300 bg-white px-4 py-2.5 text-xs font-bold text-violet-900 hover:bg-violet-50"
                    >
                      <Database className="h-4 w-4" />
                      Add / Merge 2nd Excel Sheet
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setStep1Done(true);
                      setTallyWizardStep(2);
                      if (effectiveTallyMaster.length > 0) {
                        notifyOk(`Step 1 Done ✓ — ${effectiveTallyMaster.length.toLocaleString("en-IN")} Tally items ready. Upload BOE + Packing List + Invoice next.`);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-emerald-700"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    {effectiveTallyMaster.length > 0 ? "Make Step 1 Done & Go to Step 2 →" : "Skip / Go to Step 2 (Create All as New) →"}
                  </button>
                </div>

                {effectiveTallyMaster.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 max-w-3xl mx-auto text-left pt-2">
                    <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                      <div className="text-[10px] font-bold uppercase text-slate-500">Saved Items</div>
                      <div className="text-sm font-bold text-slate-900 font-mono">
                        {effectiveTallyMaster.length.toLocaleString("en-IN")}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                      <div className="text-[10px] font-bold uppercase text-slate-500">With HSN Code</div>
                      <div className="text-sm font-bold text-violet-700 font-mono">
                        {effectiveTallyMaster.filter((i) => Boolean(i.hsnCode)).length.toLocaleString("en-IN")}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                      <div className="text-[10px] font-bold uppercase text-slate-500">Stock Groups</div>
                      <div className="text-sm font-bold text-emerald-700 font-mono">
                        {masterStockGroups.length}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-white p-2.5">
                      <div className="text-[10px] font-bold uppercase text-slate-500">Source Files</div>
                      <div className="text-[11px] font-semibold text-slate-800 truncate" title={masterFileNames.join(", ")}>
                        {masterFileNames.join(" + ") || "Browser Memory"}
                      </div>
                    </div>
                  </div>
                )}
                {masterSavedAt && (
                  <div className="text-[11px] text-emerald-800 font-medium">
                    Saved persistently in browser memory ({new Date(masterSavedAt).toLocaleString()}) — will NOT reset when you upload BOE / Packing List / Invoice.
                  </div>
                )}
              </div>

              {/* Optional Sample Tally Purchase XML Template Card */}
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-indigo-950 flex items-center gap-1.5">
                      <FileCode2 className="h-4 w-4 text-indigo-700" />
                      Optional: Upload Sample Tally Purchase XML Format (e.g. Sample_Purchase_Import.xml)
                    </div>
                    <p className="text-[11px] text-slate-600 mt-0.5">
                      Upload 1 real Purchase XML exported from this Tally company so exact Ledger names (<code>IMPORT PURCHASE</code>, <code>SWS</code> vs <code>SWS 10% NEW</code>, <code>INPUT IGST</code> vs <code>IGST</code>, <code>BCD</code>, <code>DUTY PAYABLE</code>), unit casing, and voucher format are auto-locked for every BOE.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => tallySampleInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-700 px-3.5 py-2 text-xs font-bold text-white hover:bg-indigo-800"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      {sampleTemplate ? "Replace Sample Purchase XML" : "Upload Sample Purchase XML (.xml)"}
                    </button>
                    {sampleTemplate && (
                      <button
                        type="button"
                        onClick={handleClearSampleTemplate}
                        className="rounded-lg border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                      >
                        Clear Format
                      </button>
                    )}
                  </div>
                </div>
                {sampleTemplate && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="rounded-md bg-emerald-100 px-2 py-0.5 font-bold text-emerald-900">
                      ✓ Format Locked: {sampleTemplate.sourceFileName}
                    </span>
                    <span className="rounded-md bg-indigo-100 border border-indigo-200 px-2 py-0.5 font-mono font-bold text-indigo-950">
                      {sampleTemplate.usesForexAmounts
                        ? `Multi-Currency: ${sampleTemplate.detectedCurrencyCode || "USD"} (${sampleTemplate.foreignCurrencySymbol || "$"} @ ${sampleTemplate.baseCurrencySymbol})`
                        : "Plain INR Mode"}
                    </span>
                    {sampleTemplate.companyName && (
                      <span className="rounded-md bg-white border border-indigo-200 px-2 py-0.5 font-semibold text-slate-800">
                        Company: {sampleTemplate.companyName}
                      </span>
                    )}
                    {sampleTemplate.detectedLedgersSummary.map((item, idx) => (
                      <span key={idx} className="rounded-md bg-white border border-slate-200 px-2 py-0.5 font-mono text-slate-700">
                        {item}
                      </span>
                    ))}
                    {Object.keys(sampleTemplate.unitStyleMap || {}).length > 0 && (
                      <span className="rounded-md bg-white border border-slate-200 px-2 py-0.5 font-mono text-violet-800">
                        Units: {Object.values(sampleTemplate.unitStyleMap).join(", ")}
                      </span>
                    )}
                    {sampleTemplate.sampleAmountExample && (
                      <span className="rounded-md bg-slate-900 text-amber-200 px-2 py-0.5 font-mono text-[10px]">
                        Amt Pattern: {sampleTemplate.sampleAmountExample}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {effectiveTallyMaster.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setShowMasterPreview((v) => !v)}
                      className="text-xs font-bold text-violet-800 hover:underline"
                    >
                      {showMasterPreview ? "Hide Saved Excel Items Table" : `Inspect Saved Excel Items (${effectiveTallyMaster.length.toLocaleString("en-IN")})`}
                    </button>
                    {showMasterPreview && (
                      <input
                        value={masterSearchQuery}
                        onChange={(e) => setMasterSearchQuery(e.target.value)}
                        placeholder="Search saved item name, HSN, or stock group..."
                        className="w-72 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                      />
                    )}
                  </div>
                  {showMasterPreview && (
                    <div className="max-h-64 overflow-auto border border-slate-200 rounded-xl">
                      <table className="w-full text-xs">
                        <thead className="bg-slate-100 text-[10px] uppercase text-slate-600 sticky top-0">
                          <tr>
                            <th className="py-2 px-3 text-left">Item Name</th>
                            <th className="py-2 px-3 text-left">Stock Group (Under)</th>
                            <th className="py-2 px-3 text-center">Base Unit</th>
                            <th className="py-2 px-3 text-center">Alt Unit</th>
                            <th className="py-2 px-3 text-left">HSN</th>
                            <th className="py-2 px-3 text-right">GST %</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {filteredMasterPreview.map((it) => (
                            <tr key={it.id}>
                              <td className="py-1.5 px-3 font-medium text-slate-900">{it.name}</td>
                              <td className="py-1.5 px-3 text-slate-600">{it.parentGroup}</td>
                              <td className="py-1.5 px-3 text-center font-mono">{it.baseUnit}</td>
                              <td className="py-1.5 px-3 text-center font-mono text-slate-500">{it.additionalUnit || "—"}</td>
                              <td className="py-1.5 px-3 font-mono">{it.hsnCode || "—"}</td>
                              <td className="py-1.5 px-3 text-right font-mono">{it.gstRate}%</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* STEP 2: Upload BOE + Packing List + Commercial Invoice (Repeatable per shipment) */}
          {tallyWizardStep === 2 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-bold text-slate-900">
                    Step 2: Upload Bill of Entry (BOE) + Packing List + Commercial Invoice
                  </h4>
                  <p className="text-xs text-slate-600">
                    Upload the 3 documents together for this shipment. Your Step 1 Excel Master ({effectiveTallyMaster.length.toLocaleString("en-IN")} items) remains locked in memory automatically.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTallyWizardStep(1)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    ← Back to Step 1
                  </button>
                  {draft && (
                    <button
                      type="button"
                      onClick={handleClearShipmentOnly}
                      className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-800 hover:bg-amber-100"
                    >
                      Clear Shipment Only
                    </button>
                  )}
                </div>
              </div>

              <div className="border-2 border-dashed border-indigo-300 rounded-xl p-6 bg-indigo-50/30 text-center space-y-3">
                <div className="inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-100 text-[#4c3cce]">
                  {busy ? <RefreshCw className="h-5 w-5 animate-spin" /> : <Upload className="h-5 w-5" />}
                </div>
                <div>
                  <div className="text-xs font-bold text-slate-900">
                    Select BOE PDF + Packing List PDF + Invoice PDF (or Book1 Excel / JSON)
                  </div>
                  <div className="text-[11px] text-slate-600 mt-0.5">
                    Extracts Customs Duties (BCD, SWS, CAIDC, IGST), HSN, Quantities, Alt Weights (defaults to KGS), and Forex Rates.
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-2 rounded-xl bg-[#4c3cce] px-5 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-[#3f31b8] disabled:opacity-60"
                  >
                    <FileSpreadsheet className="h-4 w-4" />
                    {busy ? "Processing BOE, Packing List & Invoice..." : draft ? "Upload Next BOE + Packing List + Invoice" : "Choose BOE + Packing List + Invoice Files"}
                  </button>
                  {draft && (
                    <button
                      type="button"
                      onClick={() => setTallyWizardStep(3)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-700"
                    >
                      Review Matched &amp; New Items ({rows.length}) →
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
              </div>
            </div>
          )}

          {/* STEP 3: Item Matching, Request New Item (<STOCKITEM ACTION="Create">) & Default KGS Alt Unit */}
          {tallyWizardStep === 3 && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                    <Sparkles className="h-4 w-4 text-violet-700" />
                    Step 3: Match Excel Master &amp; Same-HSN Rule (Default Alt Unit: KGS)
                  </h4>
                  <p className="text-[11px] text-slate-600">
                    Rule 1: If an existing Stock Item in the same HSN (or name match) can represent the BOE line, it is reused automatically (no new StockItem needed). Only unmatched items flag <strong>+ Create New &lt;STOCKITEM&gt;</strong>.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      if (effectiveTallyMaster.length > 0) {
                        const n = applyMasterMatchToCurrentRows(effectiveTallyMaster);
                        notifyOk(`Re-matched ${rows.length} items against Excel Master (with Same-HSN Rule) -> ${n} reused ✓`);
                      } else {
                        notifyErr("Upload Excel Master in Step 1 first to auto-match.");
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-violet-300 bg-violet-50 px-2.5 py-1.5 font-bold text-violet-900 hover:bg-violet-100"
                  >
                    <RefreshCw className="h-3 w-3" /> Re-Match (Same-HSN Rule)
                  </button>
                  {xmlNewStockItemsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setRows((prev) =>
                          prev.map((r) => ({
                            ...r,
                            createNewInXml: false,
                            tallyMatchNote: r.createNewInXml
                              ? "Cleared New Item flag — reuses Tally StockItem (No Master Create)"
                              : r.tallyMatchNote,
                          }))
                        );
                        notifyOk("Cleared all New <STOCKITEM> creation flags — Master StockItem creation disabled for this batch ✓");
                      }}
                      className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 font-bold text-amber-900 hover:bg-amber-100"
                    >
                      Clear New Item Flags ({xmlNewStockItemsCount})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setRows((prev) =>
                        prev.map((r) => ({
                          ...r,
                          altUnit: r.qtyUnit !== "KGS" ? "KGS" : "",
                        }))
                      );
                      notifyOk("Applied Default Alt Unit = KGS to all non-KG items ✓");
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Default Alt = KGS
                  </button>
                  <button
                    type="button"
                    onClick={() => setTallyWizardStep(4)}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-bold text-white hover:bg-[#3f31b8]"
                  >
                    Step 4: Ledgers &amp; Duties →
                  </button>
                </div>
              </div>

              {rows.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500 space-y-2">
                  <div>No BOE / Invoice items loaded yet. Upload documents in Step 2 first.</div>
                  <button
                    type="button"
                    onClick={() => setTallyWizardStep(2)}
                    className="rounded-lg bg-[#4c3cce] px-4 py-2 font-bold text-white"
                  >
                    Go to Step 2: Upload BOE + PL + Invoice
                  </button>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-100 text-[10px] uppercase text-slate-600">
                      <tr>
                        <th className="py-2 px-2 text-left w-8">#</th>
                        <th className="py-2 px-2 text-left min-w-[140px]">XML Mode (Request New)</th>
                        <th className="py-2 px-2 text-left min-w-[210px]">Tally Stock Item Name</th>
                        <th className="py-2 px-2 text-left min-w-[130px]">Stock Group (Under)</th>
                        <th className="py-2 px-2 text-left w-24">HSN / IGST%</th>
                        <th className="py-2 px-2 text-right w-28">Qty &amp; Base Unit</th>
                        <th className="py-2 px-2 text-right w-32">Alt Qty &amp; Unit (KGS)</th>
                        <th className="py-2 px-2 text-right w-36">Txn Value ({currencyCode} / ₹)</th>
                        <th className="py-2 px-2 text-right w-36">GST Taxable Value ₹</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {rows.map((r, idx) => (
                        <tr key={r.itemNo} className="hover:bg-violet-50/20">
                          <td className="py-2 px-2 font-mono text-slate-500">{r.itemNo}</td>
                          <td className="py-2 px-2 space-y-1">
                            <button
                              type="button"
                              onClick={() =>
                                setRows((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, createNewInXml: !x.createNewInXml } : x
                                  )
                                )
                              }
                              className={`w-full rounded-lg px-2 py-1 text-[10px] font-bold border text-left ${
                                r.createNewInXml
                                  ? "border-amber-300 bg-amber-50 text-amber-900"
                                  : "border-emerald-300 bg-emerald-50 text-emerald-900"
                              }`}
                            >
                              {r.createNewInXml
                                ? "+ Create New <STOCKITEM>"
                                : r.method === "HSN_REPRESENTATIVE"
                                  ? `✓ Same-HSN Reuse (${r.confidence}%)`
                                  : `✓ Reuse Master (${r.confidence}%)`}
                            </button>
                            <div className="text-[9px] text-slate-500 leading-tight">{r.tallyMatchNote}</div>
                          </td>
                          <td className="py-2 px-2 space-y-1">
                            <input
                              value={r.productName}
                              list={`tally-xml-items-${idx}`}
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
                                            ? `Matched "${hit.name}" (${hit.baseUnit})`
                                            : "Will create new <STOCKITEM> in XML",
                                        }
                                      : x
                                  )
                                );
                              }}
                              className="w-full rounded border border-slate-300 px-2 py-1 font-semibold text-slate-900"
                            />
                            <datalist id={`tally-xml-items-${idx}`}>
                              {(r.tallySuggestions.length > 0 ? r.tallySuggestions : effectiveTallyMaster.slice(0, 100)).map((it, sIdx) => (
                                <option key={sIdx} value={it.name} />
                              ))}
                            </datalist>
                            <div className="text-[10px] text-slate-500 truncate" title={r.productDesc}>
                              BOE: {r.productDesc}
                            </div>
                          </td>
                          <td className="py-2 px-2">
                            <input
                              value={r.stockGroupParent}
                              list="tally-excel-groups-list"
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, stockGroupParent: e.target.value } : x))
                                )
                              }
                              className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
                            />
                          </td>
                          <td className="py-2 px-2 space-y-1">
                            <input
                              value={r.hsnCode}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, hsnCode: e.target.value.replace(/\D/g, "").slice(0, 8) } : x
                                  )
                                )
                              }
                              className="w-full rounded border border-slate-300 px-1.5 py-0.5 font-mono text-[11px]"
                            />
                            <div className="flex items-center gap-1">
                              <span className="text-[10px] text-slate-500">IGST</span>
                              <input
                                type="number"
                                value={r.igstRate}
                                onChange={(e) =>
                                  setRows((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, igstRate: Number(e.target.value) || 0 } : x))
                                  )
                                }
                                className="w-12 rounded border border-slate-300 px-1 py-0.5 font-mono text-right text-[11px]"
                              />
                              <span className="text-[10px]">%</span>
                            </div>
                          </td>
                          <td className="py-2 px-2 space-y-1">
                            <input
                              type="number"
                              value={r.quantity}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, quantity: Number(e.target.value) || 0 } : x))
                                )
                              }
                              className="w-full rounded border border-slate-300 px-1.5 py-0.5 font-mono text-right"
                            />
                            <input
                              value={r.qtyUnit}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, qtyUnit: e.target.value.toUpperCase().slice(0, 6) } : x
                                  )
                                )
                              }
                              className="w-full rounded border border-slate-300 px-1.5 py-0.5 font-mono text-center uppercase text-[11px]"
                            />
                          </td>
                          <td className="py-2 px-2 space-y-1">
                            <input
                              type="number"
                              step="0.01"
                              value={r.altQty}
                              placeholder="Weight"
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, altQty: Number(e.target.value) || 0 } : x))
                                )
                              }
                              className="w-full rounded border border-slate-300 px-1.5 py-0.5 font-mono text-right"
                            />
                            <select
                              value={r.altUnit || (r.qtyUnit !== "KGS" ? "KGS" : "NONE")}
                              onChange={(e) =>
                                setRows((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, altUnit: e.target.value === "NONE" ? "NONE" : e.target.value } : x
                                  )
                                )
                              }
                              className="w-full rounded border border-violet-200 bg-violet-50/50 px-1 py-0.5 font-mono text-[11px] font-bold"
                            >
                              <option value="KGS">KGS (Default)</option>
                              <option value="PCS">PCS</option>
                              <option value="NONE">None</option>
                            </select>
                            {(r.altUnit || (r.qtyUnit !== "KGS" ? "KGS" : "NONE")) !== "NONE" && (
                              <div className="text-[9px] font-mono text-violet-700 text-center">
                                {r.quantity > 0 && r.altQty > 0
                                  ? `1 ${r.qtyUnit || "PCS"} ≈ ${Number((r.altQty / r.quantity).toFixed(4))} ${r.altUnit || "KGS"}`
                                  : `1 ${r.qtyUnit || "PCS"} = 1 ${r.altUnit || "KGS"}`}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-2 space-y-1 text-right font-mono">
                            <div className="flex items-center justify-end gap-1">
                              <span className="text-[10px] text-slate-500">{currencyCode}</span>
                              <input
                                type="number"
                                step="0.01"
                                value={r.amountForex}
                                onChange={(e) => {
                                  const fxVal = Number(e.target.value) || 0;
                                  const exR = Number(exchangeRateStr || draft?.exchangeRate || 1) || 1;
                                  setRows((prev) =>
                                    prev.map((x, i) =>
                                      i === idx
                                        ? {
                                            ...x,
                                            amountForex: fxVal,
                                            rateForex: x.quantity > 0 ? Number((fxVal / x.quantity).toFixed(6)) : x.rateForex,
                                            basicAmountInr: Number((fxVal * exR).toFixed(2)),
                                          }
                                        : x
                                    )
                                  );
                                }}
                                className="w-24 rounded border border-indigo-200 bg-indigo-50/40 px-1.5 py-0.5 text-right font-bold text-indigo-950"
                              />
                            </div>
                            <div className="flex items-center justify-end gap-1">
                              <span className="text-[10px] text-slate-500">₹</span>
                              <input
                                type="number"
                                step="0.01"
                                value={r.basicAmountInr}
                                onChange={(e) => {
                                  const inrVal = Number(e.target.value) || 0;
                                  setRows((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, basicAmountInr: inrVal } : x))
                                  );
                                }}
                                className="w-24 rounded border border-slate-300 px-1.5 py-0.5 text-right text-[11px] font-semibold"
                              />
                            </div>
                          </td>
                          <td className="py-2 px-2 space-y-1 text-right font-mono">
                            <input
                              type="number"
                              step="0.01"
                              value={r.taxableAmount}
                              onChange={(e) => {
                                setTaxManuallyEdited(true);
                                const taxVal = Number(e.target.value) || 0;
                                setRows((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, taxableAmount: taxVal } : x))
                                );
                              }}
                              className="w-28 rounded border border-emerald-300 bg-emerald-50/30 px-1.5 py-0.5 text-right font-bold text-slate-900"
                            />
                            <div className="text-[10px] text-violet-700">
                              IGST ₹{fmtInr(Number(((r.taxableAmount * r.igstRate) / 100).toFixed(2)))}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* STEP 4: Import Purchase Voucher Header & Ledger Preview */}
          {tallyWizardStep === 4 && (
            <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div>
                  <h4 className="text-sm font-bold text-slate-900">
                    Step 4: Import Purchase Voucher &amp; Required Basic Tally Information
                  </h4>
                  <p className="text-xs text-slate-600">
                    Confirm exact Party Ledger name, required GST charge ledgers, customs duty ledgers (BCD, SWS, IGST → Duty Payable), forex rate, and double-entry balance before downloading XML.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => tallySampleInputRef.current?.click()}
                    className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-900 hover:bg-indigo-100"
                  >
                    {sampleTemplate ? `Template: ${sampleTemplate.sourceFileName}` : "Upload DayBook / Sample Purchase XML (.xml)"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTallyWizardStep(3)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    ← Back to Items
                  </button>
                  <button
                    type="button"
                    onClick={() => setTallyWizardStep(5)}
                    className="rounded-lg bg-violet-700 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-violet-800"
                  >
                    Step 5: Download XML / JSON →
                  </button>
                </div>
              </div>

              {/* Required Basic Info Check: Party Exact Name + Required GST & Duty Ledgers */}
              {rows.length > 0 && (
                <div
                  className={`rounded-xl border p-3.5 space-y-3 text-xs ${
                    basicLedgerVerification.needsBasicConfirm
                      ? "border-amber-300 bg-amber-50/70"
                      : "border-emerald-200 bg-emerald-50/60"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-slate-900 flex items-center gap-1.5">
                      {basicLedgerVerification.needsBasicConfirm ? (
                        <AlertTriangle className="h-4 w-4 text-amber-600" />
                      ) : (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      )}
                      {basicLedgerVerification.needsBasicConfirm
                        ? "Required Basic Info Needed Before XML Export — Confirm Exact Party & GST Ledger Names"
                        : "Basic Tally Party & Required GST / Duty Ledgers Verified ✓"}
                    </div>
                    <span className="text-[11px] font-mono text-slate-600">
                      {basicLedgerVerification.knownLedgerCount > 0
                        ? `Checked against ${basicLedgerVerification.knownLedgerCount} uploaded Tally ledger(s)`
                        : "Tip: Upload a Tally DayBook XML export in Step 1 to auto-verify exact ledger names"}
                    </span>
                  </div>

                  {/* 1. Party Exact Ledger Check + Suggestions from Tally XML */}
                  <div className="rounded-lg border border-white/80 bg-white p-2.5 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-slate-800">
                        1. Exact Supplier / Party Ledger Name (in Tally):
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                          basicLedgerVerification.partyInTally
                            ? "bg-emerald-100 text-emerald-800"
                            : createSupplierLedgerInXml
                              ? "bg-amber-100 text-amber-900"
                              : "bg-rose-100 text-rose-800"
                        }`}
                      >
                        {basicLedgerVerification.partyInTally
                          ? "✓ Exact Tally Party Match"
                          : createSupplierLedgerInXml
                            ? "New Party (Will Auto-Create in Master XML)"
                            : "⚠ Not Found in Tally — Pick Match or Enable Auto-Create"}
                      </span>
                    </div>
                    {!basicLedgerVerification.partyInTally && partyLedgerMatch.candidates.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <span className="text-[11px] font-semibold text-amber-900">
                          Closest Tally Party Match (click to use exact Tally spelling):
                        </span>
                        {partyLedgerMatch.candidates.map((cand) => (
                          <button
                            key={cand.name}
                            type="button"
                            onClick={() => setSupplierName(cand.name)}
                            className="rounded-md border border-indigo-300 bg-indigo-50 px-2 py-1 text-[11px] font-bold text-indigo-950 hover:bg-indigo-100"
                          >
                            Use: &quot;{cand.name}&quot; ({cand.score}%)
                          </button>
                        ))}
                      </div>
                    )}
                    {!basicLedgerVerification.partyInTally && knownPartyLedgers.length > 0 && partyLedgerMatch.candidates.length === 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        <span className="text-[11px] text-slate-600">Known Tally Parties from DayBook:</span>
                        {knownPartyLedgers.slice(0, 5).map((nm) => (
                          <button
                            key={nm}
                            type="button"
                            onClick={() => setSupplierName(nm)}
                            className="rounded-md border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-800 hover:bg-slate-100"
                          >
                            {nm}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 2. Required GST Charge & Customs Ledgers Checklist */}
                  <div className="rounded-lg border border-white/80 bg-white p-2.5 space-y-1.5">
                    <div className="font-bold text-slate-800">
                      2. Required GST &amp; Duty Charge Ledgers for this BOE:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {basicLedgerVerification.checks.map((chk) => (
                        <span
                          key={chk.key}
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-mono ${
                            chk.inTally
                              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                              : "border-amber-300 bg-amber-50 text-amber-950 font-bold"
                          }`}
                        >
                          <span>{chk.inTally ? "✓" : "?"}</span>
                          <span>{chk.role}:</span>
                          <strong>{chk.name}</strong>
                        </span>
                      ))}
                    </div>
                    {basicLedgerVerification.missingTaxAndDuty.length > 0 && (
                      <div className="text-[11px] text-amber-900">
                        Please confirm the highlighted exact ledger name(s) below (or keep &quot;Auto-create missing ledgers&quot; checked to include them in the Master XML).
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <label className="space-y-1">
                  <span className="font-bold text-slate-700">Voucher / BOE Date</span>
                  <input
                    type="date"
                    value={docDateIso}
                    onChange={(e) => setDocDateIso(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-bold text-slate-700">Invoice No.</span>
                  <input
                    value={invoiceNo}
                    onChange={(e) => setInvoiceNo(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono font-bold"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-bold text-slate-700">BOE No. &amp; Port</span>
                  <div className="flex gap-2">
                    <input
                      value={docNo}
                      onChange={(e) => setDocNo(e.target.value)}
                      placeholder="BOE No"
                      className="w-2/3 rounded-lg border border-slate-300 px-3 py-2 font-mono font-bold"
                    />
                    <input
                      value={portCode}
                      onChange={(e) => setPortCode(e.target.value.toUpperCase())}
                      placeholder="Port"
                      className="w-1/3 rounded-lg border border-slate-300 px-2 py-2 font-mono uppercase"
                    />
                  </div>
                </label>

                <div className="space-y-1">
                  <label className="block space-y-1">
                    <span className="font-bold text-slate-700">Foreign Supplier Ledger (PARTYLEDGERNAME)</span>
                    <input
                      value={supplierName}
                      list="tally-known-party-ledgers-list"
                      placeholder="Exact Ledger Name as per Tally"
                      onChange={(e) => setSupplierName(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
                    />
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-violet-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={createSupplierLedgerInXml}
                      onChange={(e) => setCreateSupplierLedgerInXml(e.target.checked)}
                      className="rounded border-slate-300 text-violet-700"
                    />
                    Auto-create Supplier &lt;LEDGER&gt; if missing
                  </label>
                </div>

                <div className="space-y-1">
                  <label className="block space-y-1">
                    <span className="font-bold text-slate-700">Voucher Type &amp; Buyer Name</span>
                    <div className="flex gap-2">
                      <input
                        value={voucherTypeName}
                        list="tally-known-vchtypes-list"
                        placeholder="Purchase"
                        onChange={(e) => setVoucherTypeName(e.target.value)}
                        className="w-1/3 rounded-lg border border-slate-300 px-2.5 py-2 font-semibold"
                      />
                      <input
                        value={consigneeName}
                        onChange={(e) => setConsigneeName(e.target.value)}
                        placeholder="e.g. Demo Buyer Pvt Ltd"
                        className="w-2/3 rounded-lg border border-slate-300 px-3 py-2 font-semibold"
                      />
                    </div>
                  </label>
                  <label className="block space-y-1">
                    <span className="text-[10px] font-bold text-slate-500">Tally Open Company Target (blank = active company)</span>
                    <input
                      value={tallyCompanyOverride}
                      onChange={(e) => setTallyCompanyOverride(e.target.value)}
                      placeholder="Leave blank to import into currently open company"
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-[11px]"
                    />
                  </label>
                </div>
                <div className="space-y-1">
                  <label className="block space-y-1">
                    <span className="font-bold text-slate-700">Currency &amp; Exchange Rate</span>
                    <div className="flex gap-2">
                      <input
                        value={currencyCode}
                        onChange={(e) => setCurrencyCode(e.target.value.toUpperCase())}
                        className="w-1/3 rounded-lg border border-slate-300 px-2 py-2 font-mono uppercase font-bold"
                      />
                      <input
                        type="number"
                        step="0.01"
                        value={exchangeRateStr}
                        onChange={(e) => setExchangeRateStr(e.target.value)}
                        className="w-2/3 rounded-lg border border-slate-300 px-3 py-2 font-mono font-bold"
                      />
                    </div>
                  </label>
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-indigo-900 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={useForexInTallyXml}
                        onChange={(e) => setUseForexInTallyXml(e.target.checked)}
                        className="rounded border-slate-300 text-indigo-700"
                      />
                      Record in Multi-Currency ({currencyCode || "USD"} @ Base)
                    </label>
                    {useForexInTallyXml && (
                      <div className="inline-flex items-center gap-1">
                        <span className="text-[10px] text-slate-500">Tally Base Symbol:</span>
                        {(["?", "₹"] as const).map((symOpt) => (
                          <button
                            key={symOpt}
                            type="button"
                            onClick={() => setBaseCurrencySymbol(symOpt)}
                            className={`px-1.5 py-0.5 rounded border text-[11px] font-mono font-bold ${
                              baseCurrencySymbol === symOpt
                                ? "bg-indigo-700 text-white border-indigo-700"
                                : "bg-white text-slate-700 border-slate-300"
                            }`}
                          >
                            {symOpt}
                          </button>
                        ))}
                        <input
                          value={baseCurrencySymbol}
                          onChange={(e) => setBaseCurrencySymbol(e.target.value || "?")}
                          title="Custom Tally Base Currency Symbol (? or ₹)"
                          className="w-9 rounded border border-slate-300 px-1 py-0.5 text-center font-mono text-[11px]"
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block space-y-1">
                    <span className="font-bold text-slate-700">Import Purchase &amp; IGST Prefix</span>
                    <div className="flex gap-2">
                      <input
                        value={purchaseLedgerName}
                        list="tally-known-ledgers-list"
                        onChange={(e) => setPurchaseLedgerName(e.target.value)}
                        placeholder="IMPORT PURCHASE"
                        className="w-1/2 rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
                      />
                      <input
                        value={igstLedgerPrefix}
                        onChange={(e) => setIgstLedgerPrefix(e.target.value)}
                        placeholder="INPUT IGST / IGST"
                        className="w-1/2 rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
                      />
                    </div>
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-violet-900 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoCreateRequiredLedgers}
                      onChange={(e) => setAutoCreateRequiredLedgers(e.target.checked)}
                      className="rounded border-slate-300 text-violet-700"
                    />
                    Auto-create missing Units, Group, Purchase, Duty &amp; IGST ledgers (uncheck if all ledgers already exist in Tally)
                  </label>
                </div>
                <label className="space-y-1">
                  <span className="font-bold text-slate-700">BCD / SWS / Other Duty Ledgers</span>
                  <div className="flex gap-1.5">
                    <input
                      value={bcdLedgerName}
                      list="tally-known-ledgers-list"
                      onChange={(e) => setBcdLedgerName(e.target.value)}
                      placeholder="BCD"
                      className="w-1/3 rounded-lg border border-slate-300 px-2 py-2 font-mono"
                    />
                    <input
                      value={swsLedgerName}
                      list="tally-known-ledgers-list"
                      onChange={(e) => setSwsLedgerName(e.target.value)}
                      placeholder="SWS"
                      className="w-1/3 rounded-lg border border-slate-300 px-2 py-2 font-mono"
                    />
                    <input
                      value={otherCustomDutyLedgerName}
                      list="tally-known-ledgers-list"
                      onChange={(e) => setOtherCustomDutyLedgerName(e.target.value)}
                      placeholder="CUSTOM DUTY OTHER"
                      className="w-1/3 rounded-lg border border-slate-300 px-2 py-2 font-mono"
                    />
                  </div>
                </label>
                <label className="space-y-1">
                  <span className="font-bold text-slate-700">Duty Payable &amp; Godown</span>
                  <div className="flex gap-2">
                    <input
                      value={dutyPayableLedgerName}
                      list="tally-known-ledgers-list"
                      onChange={(e) => setDutyPayableLedgerName(e.target.value)}
                      placeholder="DUTY PAYABLE"
                      className="w-1/2 rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
                    />
                    <input
                      value={godownName}
                      onChange={(e) => setGodownName(e.target.value)}
                      placeholder="Main Location"
                      className="w-1/2 rounded-lg border border-slate-300 px-2.5 py-2"
                    />
                  </div>
                </label>
              </div>

              {/* Dynamic Per-Rate IGST Exact Tally Ledger Overrides */}
              {activeIgstRates.length > 0 && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 space-y-2 text-xs">
                  <div className="font-bold text-indigo-950">
                    Exact Tally Ledger Names per IGST Tax Rate (e.g. &quot;INPUT IGST 18%&quot; vs &quot;IGST 18%&quot; vs &quot;INPUT IGST 28 %&quot;)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {activeIgstRates.map((rate) => {
                      const val =
                        igstRateLedgerMap[String(rate)] ??
                        sampleTemplate?.igstLedgersByRate?.[String(rate)] ??
                        `${igstLedgerPrefix || "INPUT IGST"} ${rate}%`;
                      return (
                        <label key={rate} className="space-y-0.5">
                          <span className="text-[11px] font-semibold text-slate-700">IGST @ {rate}% Ledger Name</span>
                          <input
                            value={val}
                            list="tally-known-ledgers-list"
                            onChange={(e) =>
                              setIgstRateLedgerMap((prev) => ({
                                ...prev,
                                [String(rate)]: e.target.value,
                              }))
                            }
                            className="w-full rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 font-mono font-bold text-slate-900"
                          />
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Live Tally Ledger Posting & Exact Balance Checklist */}
              {tallyPostingPreview.entries.length > 0 && (
                <div className="rounded-xl border border-slate-200 overflow-hidden text-xs">
                  <div className="px-3.5 py-2 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-900">
                      Exact Tally Voucher Posting Preview ({voucherTypeName || "Purchase"} • {tallyCompanyOverride.trim() || "Open Company in Tally"})
                    </span>
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[11px]">
                      <span className="text-indigo-900 font-semibold">
                        Txn Value: ₹{fmtInr(tallyPostingPreview.txnTotalInr)}
                      </span>
                      <span className="text-amber-800 font-semibold">
                        GST Taxable Base: ₹{fmtInr(tallyPostingPreview.taxableTotalInr)}
                      </span>
                      <span className="font-bold text-emerald-700">
                        ✓ Dr ₹{fmtInr(tallyPostingPreview.totalDr)} = Cr ₹{fmtInr(tallyPostingPreview.totalCr)}
                      </span>
                    </div>
                  </div>
                  <table className="w-full">
                    <thead className="bg-slate-50 text-[10px] uppercase text-slate-500">
                      <tr>
                        <th className="py-1.5 px-3 text-left">Posting Role</th>
                        <th className="py-1.5 px-3 text-left">Exact Tally Ledger Name</th>
                        <th className="py-1.5 px-3 text-center">Status</th>
                        <th className="py-1.5 px-3 text-right">Dr / Cr ₹</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {tallyPostingPreview.entries.map((entry, eIdx) => {
                        const inKnown = masterLedgerNames.some(
                          (m) => m.trim().toLowerCase() === entry.ledgerName.trim().toLowerCase()
                        );
                        return (
                          <tr key={eIdx}>
                            <td className="py-1.5 px-3 text-slate-600">{entry.role}</td>
                            <td className="py-1.5 px-3 font-mono font-bold text-slate-900">{entry.ledgerName}</td>
                            <td className="py-1.5 px-3 text-center">
                              <span
                                className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                  inKnown
                                    ? "bg-emerald-100 text-emerald-800"
                                    : autoCreateRequiredLedgers || (entry.side === "Cr" && entry.role.startsWith("Overseas Supplier") && createSupplierLedgerInXml)
                                      ? "bg-amber-100 text-amber-800"
                                      : "bg-slate-100 text-slate-700"
                                }`}
                              >
                                {inKnown
                                  ? "Matched Tally Ledger"
                                  : autoCreateRequiredLedgers || (entry.side === "Cr" && entry.role.startsWith("Overseas Supplier") && createSupplierLedgerInXml)
                                    ? "Auto-Create if Missing"
                                    : "Must Exist in Tally"}
                              </span>
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono font-semibold">
                              {entry.side} ₹{fmtInr(entry.amount)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* STEP 5: Download XML, JSON, or Both & Process Next Shipment */}
          {tallyWizardStep === 5 && (
            <div className="bg-white border border-violet-200 rounded-2xl p-5 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-bold text-slate-900">
                    Step 5: Download Tally XML, E-Way JSON, or Both
                  </h4>
                  <p className="text-xs text-slate-600">
                    Import the XML into TallyPrime via <strong>Gateway → Import Data → Vouchers</strong>. It creates{" "}
                    <strong>{xmlNewStockItemsCount}</strong> requested new StockItem(s) (with default Alt Unit <strong>KGS</strong>), reuses{" "}
                    <strong>{xmlReusedCount}</strong> matched item(s), and enters your Import Purchase voucher.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setTallyWizardStep(4)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  ← Back to Ledgers
                </button>
              </div>

              {rows.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  Upload BOE + Packing List + Invoice in Step 2 to generate XML / JSON.
                </div>
              ) : (
                <>
                  {/* Master vs Voucher Readiness Notice */}
                  <div
                    className={`rounded-xl border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
                      basicLedgerVerification.masterXmlRequired
                        ? "border-amber-300 bg-amber-50 text-amber-950"
                        : "border-emerald-200 bg-emerald-50 text-emerald-950"
                    }`}
                  >
                    <div>
                      {basicLedgerVerification.masterXmlRequired ? (
                        <>
                          <strong>Master File Required First:</strong> Creates{" "}
                          <strong>{xmlNewStockItemsCount}</strong> new StockItem(s) &amp;{" "}
                          <strong>{basicLedgerVerification.missingLedgersForMaster}</strong> missing Ledger(s), then import the Voucher File.
                        </>
                      ) : (
                        <>
                          <strong>Master File NOT Required ✓</strong> — All{" "}
                          <strong>{xmlReusedCount}</strong> item(s) matched existing StockItems (by Name / Same-HSN rule) and all Party, GST &amp; Duty ledgers already exist in Tally! Only upload the <strong>Voucher File</strong>.
                        </>
                      )}
                    </div>
                    {basicLedgerVerification.needsBasicConfirm && (
                      <button
                        type="button"
                        onClick={() => setTallyWizardStep(4)}
                        className="rounded-lg border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                      >
                        Confirm Basic Info in Step 4 →
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {basicLedgerVerification.masterXmlRequired ? (
                      <button
                        type="button"
                        onClick={() => handleDownloadScopedTallyXml("masters_only")}
                        className="rounded-xl bg-amber-600 hover:bg-amber-700 text-white p-4 text-left space-y-1 shadow-sm transition"
                      >
                        <div className="flex items-center justify-between font-bold text-sm">
                          <span>1. Download Master File (.xml)</span>
                          <Database className="h-5 w-5" />
                        </div>
                        <div className="text-[11px] text-amber-100">
                          Creates {xmlNewStockItemsCount} new item(s) &amp; {basicLedgerVerification.missingLedgersForMaster} missing ledger(s) (Alt+O → Masters)
                        </div>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleDownloadScopedTallyXml("vouchers_only")}
                        className="rounded-xl bg-violet-700 hover:bg-violet-800 text-white p-4 text-left space-y-1 shadow-sm transition"
                      >
                        <div className="flex items-center justify-between font-bold text-sm">
                          <span>1. Download Voucher XML (.xml)</span>
                          <FileCode2 className="h-5 w-5" />
                        </div>
                        <div className="text-[11px] text-violet-100">
                          Clean Import Purchase Voucher only — zero unneeded Master creates (Alt+O → Transactions)
                        </div>
                      </button>
                    )}

                    {basicLedgerVerification.masterXmlRequired ? (
                      <button
                        type="button"
                        onClick={() => handleDownloadScopedTallyXml("vouchers_only")}
                        className="rounded-xl bg-violet-700 hover:bg-violet-800 text-white p-4 text-left space-y-1 shadow-sm transition"
                      >
                        <div className="flex items-center justify-between font-bold text-sm">
                          <span>2. Download Voucher XML (.xml)</span>
                          <FileCode2 className="h-5 w-5" />
                        </div>
                        <div className="text-[11px] text-violet-100">
                          Import Purchase Voucher ({currencyCode} multi-currency • Alt+O → Transactions)
                        </div>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleDownloadJson}
                        className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white p-4 text-left space-y-1 shadow-sm transition"
                      >
                        <div className="flex items-center justify-between font-bold text-sm">
                          <span>2. Download E-Way JSON</span>
                          <FileJson className="h-5 w-5" />
                        </div>
                        <div className="text-[11px] text-emerald-100">
                          Official NIC E-Way Bill Portal JSON (v1.0.0621)
                        </div>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleDownloadTallyXml}
                      className="rounded-xl bg-slate-900 hover:bg-slate-800 text-white p-4 text-left space-y-1 shadow-sm transition"
                    >
                      <div className="flex items-center justify-between font-bold text-sm">
                        <span>{basicLedgerVerification.masterXmlRequired ? "3. Combined XML (Master + Voucher)" : "3. Combined XML (Full Bundle)"}</span>
                        <Download className="h-5 w-5" />
                      </div>
                      <div className="text-[11px] text-slate-300">
                        Single XML containing required Masters + Import Purchase Voucher
                      </div>
                    </button>
                  </div>

                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 px-3.5 py-2.5 text-[11px] text-indigo-950 space-y-1">
                    <div>
                      <strong>How to import in TallyPrime:</strong>{" "}
                      {basicLedgerVerification.masterXmlRequired
                        ? <>Import <strong>Master File (.xml)</strong> via <strong>Alt+O → Masters</strong> first, then import <strong>Voucher XML (.xml)</strong> via <strong>Alt+O → Transactions</strong> (or use Combined XML via Alt+O → Transactions).</>
                        : <>Import <strong>Voucher XML (.xml)</strong> directly via <strong>Alt+O → Transactions</strong> (if Day Book looks empty, check <strong>Alt+F2 Period</strong> for BOE date <code>{docDateIso}</code>).</>}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                    <div className="flex flex-wrap items-center gap-2">
                      {basicLedgerVerification.masterXmlRequired && (
                        <button
                          type="button"
                          onClick={handleDownloadJson}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100"
                        >
                          <FileJson className="h-3.5 w-3.5" />
                          E-Way JSON (.json)
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleDownloadBothXmlAndJson}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-violet-300 bg-violet-50 px-3 py-2 text-xs font-bold text-violet-900 hover:bg-violet-100"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Both (XML + JSON)
                      </button>
                      {!basicLedgerVerification.masterXmlRequired && (
                        <button
                          type="button"
                          onClick={() => handleDownloadScopedTallyXml("masters_only")}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Force Masters XML
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleDownloadTallyWorkbookXlsx}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 bg-teal-50 px-3 py-2 text-xs font-bold text-teal-900 hover:bg-teal-100"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5" />
                        Tally Sheet2 (.xlsx)
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadCalcCsv}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
                      >
                        <FileSpreadsheet className="h-3.5 w-3.5" />
                        Tax Calc CSV
                      </button>
                      {effectiveTallyMaster.length > 0 && (
                        <button
                          type="button"
                          onClick={handleDownloadUpdatedMasterCsv}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-xs font-bold text-violet-900 hover:bg-violet-100"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Updated Master (.csv)
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setShowRawXml((v) => !v)}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        {showRawXml ? "Hide Tally XML Preview" : "Preview Tally XML"}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={handleClearShipmentOnly}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-4 py-2 text-xs font-bold text-white hover:bg-[#3f31b8]"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      Upload Next BOE + PL + Invoice (Keep Excel Master)
                    </button>
                  </div>

                  {showRawXml && tallyXmlString && (
                    <pre className="max-h-80 overflow-auto rounded-xl bg-slate-900 p-3.5 text-[11px] font-mono text-violet-200 leading-relaxed">
                      {tallyXmlString}
                    </pre>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
      {activeTool === "tds_working" && (
        <TdsWorkingPanel
          publicMode={publicMode}
          defaultTan={currentEntity?.tan_number || ""}
          defaultPan={currentEntity?.pan_number || ""}
          defaultGstin={currentEntity?.gstin || ""}
          defaultName={currentEntity?.name || ""}
          onStatus={onStatus}
          onError={onError}
        />
      )}
    </div>
  );
}
