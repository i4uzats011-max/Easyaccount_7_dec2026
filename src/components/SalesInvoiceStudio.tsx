"use client";

import { useMemo, useState } from "react";
import {
  CheckCircle2,
  Cloud,
  FileDown,
  Layers,
  Plus,
  Printer,
  Sparkles,
  Trash2,
  Truck,
  UserPlus,
  Wand2,
} from "lucide-react";
import type { Entity, GlAccount, InventoryItem, PartyProfile, Voucher } from "@/db/schema";
import { parseEntityFeatures } from "@/lib/features";

export type InvoiceFormatId = "classic" | "modern" | "thermal" | "minimal";

interface VoucherSeries {
  id: string;
  name: string;
  prefix: string;
  docType: "TAX_INVOICE" | "BILL_OF_SUPPLY" | "DELIVERY_CHALLAN" | "SELF_INVOICE";
}

interface InvoiceItemRow {
  id: string;
  description: string;
  godown: string;
  hsnCode: string;
  hsnDescription: string;
  supplyType: "Goods" | "Services" | "Capital Goods";
  taxabilityType: "Taxable" | "Exempt" | "Nil Rated" | "Non-GST";
  rateSource: "As per Masters/Company" | "Specify Details Here" | "Use GST Classification";
  natureOfTransaction: "System Inferred" | "Local Sales - Taxable" | "Interstate Sales - Taxable" | "Exports - Zero-Rated" | "RCM Supply";
  qty: string;
  unit: string;
  rate: string;
  discountPct: string;
  useCustomTaxable: boolean;
  customTaxableValue: string;
  gstRate: string;
  cessRate: string;
  isRcm: boolean;
}

interface JournalDrCrRow {
  id: string;
  side: "Dr" | "Cr";
  accountId: string;
  amount: string;
  refNote: string;
}

interface StockTransferRow {
  id: string;
  itemId: string;
  itemName: string;
  godown: string;
  qty: string;
  rate: string;
  unit: string;
}

const DEFAULT_SALES_SERIES: VoucherSeries[] = [
  { id: "tax_inv", name: "Sales (Tax Invoice)", prefix: "INV", docType: "TAX_INVOICE" },
  { id: "retail_cash", name: "Retail Cash Memo", prefix: "RET", docType: "TAX_INVOICE" },
  { id: "export_sez", name: "Export / SEZ Invoice", prefix: "EXP", docType: "BILL_OF_SUPPLY" },
  { id: "delivery_chl", name: "Delivery Challan", prefix: "CHL", docType: "DELIVERY_CHALLAN" },
  { id: "self_rcm", name: "Self-Invoice (RCM)", prefix: "RCM", docType: "SELF_INVOICE" },
];

const DEFAULT_PURCHASE_SERIES: VoucherSeries[] = [
  { id: "pur_inv", name: "Purchase Invoice", prefix: "PUR", docType: "TAX_INVOICE" },
  { id: "pur_rcm", name: "RCM Self-Invoice", prefix: "PRCM", docType: "SELF_INVOICE" },
  { id: "pur_bos", name: "Exempt / Composition", prefix: "PBOS", docType: "BILL_OF_SUPPLY" },
];

const GST_STATE_NAMES: Record<string, string> = {
  "01": "Jammu & Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "19": "West Bengal",
  "24": "Gujarat",
  "27": "Maharashtra",
  "29": "Karnataka",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "36": "Telangana",
};

function amountInIndianWords(num: number): string {
  const rounded = Math.round(Math.abs(num));
  if (rounded === 0) return "Zero Rupees Only";
  const ones = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
    "Seventeen", "Eighteen", "Nineteen",
  ];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const twoDigits = (n: number) =>
    n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? " " + ones[n % 10] : ""}`;
  const threeDigits = (n: number) =>
    n >= 100
      ? `${ones[Math.floor(n / 100)]} Hundred${n % 100 ? " " + twoDigits(n % 100) : ""}`
      : twoDigits(n);

  const crore = Math.floor(rounded / 10000000);
  const lakh = Math.floor((rounded % 10000000) / 100000);
  const thousand = Math.floor((rounded % 100000) / 1000);
  const rest = rounded % 1000;
  const parts: string[] = [];
  if (crore) parts.push(`${twoDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (rest) parts.push(threeDigits(rest));
  return `${parts.join(" ")} Rupees Only`;
}

function formatInr(n: number) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function makeEmptyRow(): InvoiceItemRow {
  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    description: "",
    godown: "Main Location",
    hsnCode: "8471",
    hsnDescription: "",
    supplyType: "Goods",
    taxabilityType: "Taxable",
    rateSource: "As per Masters/Company",
    natureOfTransaction: "System Inferred",
    qty: "1",
    unit: "pcs",
    rate: "10000",
    discountPct: "0",
    useCustomTaxable: false,
    customTaxableValue: "",
    gstRate: "18",
    cessRate: "0",
    isRcm: false,
  };
}

interface SalesInvoiceStudioProps {
  tenantId: string;
  entities: Entity[];
  selectedEntityId: string;
  onSelectEntityId: (id: string) => void;
  voucherType: "SALES" | "PURCHASE" | "JOURNAL" | "MANUFACTURING";
  onSwitchVoucherType: (
    next: "SALES" | "PURCHASE" | "BANK" | "JOURNAL" | "EXPENSE" | "INTER_BRANCH" | "PAYROLL" | "MANUFACTURING"
  ) => void;
  accounts: GlAccount[];
  trialBalance?: Array<{ accountId: string; netBalance: number }>;
  parties: PartyProfile[];
  inventoryItems: InventoryItem[];
  lastPostedVoucher: Voucher | null;
  alteringVoucher?: Voucher | null;
  alteringLines?: Array<{
    id: string;
    account_id: string;
    debit: string;
    credit: string;
    hsn_code: string | null;
    gst_rate: string | null;
    is_rcm: boolean;
    item_description: string | null;
    description: string;
  }>;
  onCancelAlter?: () => void;
  onReloadWorkspace: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

export function SalesInvoiceStudio({
  tenantId,
  entities,
  selectedEntityId,
  onSelectEntityId,
  voucherType,
  onSwitchVoucherType,
  accounts,
  trialBalance = [],
  parties,
  inventoryItems,
  lastPostedVoucher,
  alteringVoucher = null,
  alteringLines = [],
  onCancelAlter,
  onReloadWorkspace,
  onStatus,
  onError,
}: SalesInvoiceStudioProps) {
  const isJournal = voucherType === "JOURNAL";
  const isStockJournal = voucherType === "MANUFACTURING";
  const isSales = voucherType === "SALES";
  const currentEntity = useMemo(
    () => entities.find((e) => e.id === selectedEntityId) ?? entities[0] ?? null,
    [entities, selectedEntityId]
  );
  const features = useMemo(
    () => parseEntityFeatures(currentEntity?.feature_flags),
    [currentEntity]
  );
  const isGstActive = Boolean(currentEntity?.is_gst_registered);

  // Format & Tally Step States
  const [invoiceFormat, setInvoiceFormat] = useState<InvoiceFormatId>("classic");
  const [customSeries, setCustomSeries] = useState<VoucherSeries[]>([]);
  const seriesOptions = useMemo(
    () => [...(isSales ? DEFAULT_SALES_SERIES : DEFAULT_PURCHASE_SERIES), ...customSeries],
    [isSales, customSeries]
  );
  const [selectedSeriesId, setSelectedSeriesId] = useState<string>(
    isSales ? "tax_inv" : "pur_inv"
  );
  const activeSeries = useMemo(
    () => seriesOptions.find((s) => s.id === selectedSeriesId) ?? seriesOptions[0],
    [seriesOptions, selectedSeriesId]
  );

  // Tally Header Details (No., Reference No., Ref Date, Voucher Date, Payment Terms)
  const [postingDate, setPostingDate] = useState("2026-12-06");
  const [referenceNo, setReferenceNo] = useState("");
  const [referenceDate, setReferenceDate] = useState("2026-12-06");
  const [paymentTermsDays, setPaymentTermsDays] = useState("30");
  const [narration, setNarration] = useState("");
  const [tdsRate, setTdsRate] = useState("0");
  const [tdsSection, setTdsSection] = useState("194J");

  // Step 2: Tally Sales/Purchase Ledger Selection
  const primaryGroupAccounts = useMemo(() => {
    const preferredGroup = isSales ? "REVENUE" : "EXPENSE";
    const matching = accounts.filter((a) => a.account_group === preferredGroup);
    return matching.length > 0 ? matching : accounts;
  }, [accounts, isSales]);
  const [mainLedgerId, setMainLedgerId] = useState<string>("");
  const resolvedMainLedgerId =
    primaryGroupAccounts.find((a) => a.id === mainLedgerId)?.id ??
    primaryGroupAccounts[0]?.id ??
    accounts[0]?.id ??
    "";

  // Step 3: Party Combobox + Party Details (Bill To & Ship To)
  const partyGroupAccounts = useMemo(() => {
    const preferredGroup = isSales ? "ASSET" : "LIABILITY";
    const matching = accounts.filter((a) => a.account_group === preferredGroup);
    return matching.length > 0 ? matching : accounts;
  }, [accounts, isSales]);
  const [partyQuery, setPartyQuery] = useState("");
  const [partyDropdownOpen, setPartyDropdownOpen] = useState(false);
  const [selectedPartyId, setSelectedPartyId] = useState<string>("");
  const [partyName, setPartyName] = useState("");
  const [partyGstin, setPartyGstin] = useState("");
  const [partyPan, setPartyPan] = useState("");
  const [partyGlId, setPartyGlId] = useState("");
  const [supplyMode, setSupplyMode] = useState<"AUTO" | "INTRA" | "INTER">("AUTO");

  // Tally Popups: Party Details | Dispatch Details | F12 Configure
  const [showPartyDetailsModal, setShowPartyDetailsModal] = useState(false);
  const [buyerAddress, setBuyerAddress] = useState("");
  const [buyerState, setBuyerState] = useState("Delhi");
  const [buyerPincode, setBuyerPincode] = useState("");
  const [buyerRegType, setBuyerRegType] = useState<"Regular" | "Composition" | "Unregistered" | "Consumer">("Regular");
  const [sameAsBuyer, setSameAsBuyer] = useState(true);
  const [consigneeName, setConsigneeName] = useState("");
  const [consigneeAddress, setConsigneeAddress] = useState("");
  const [consigneeState, setConsigneeState] = useState("Delhi");
  const [consigneePincode, setConsigneePincode] = useState("");
  const [consigneeGstin, setConsigneeGstin] = useState("");

  const [showF12Modal, setShowF12Modal] = useState(false);
  const [f12ProvideBuyer, setF12ProvideBuyer] = useState(true);
  const [f12ProvideDispatch, setF12ProvideDispatch] = useState(true);
  const [f12ShowCurBalance, setF12ShowCurBalance] = useState(true);
  const [f12RateInclusiveTax, setF12RateInclusiveTax] = useState(false);
  const [f12ShowDiscountCol, setF12ShowDiscountCol] = useState(false);
  const [f12PopupGstOnItem, setF12PopupGstOnItem] = useState(true);
  const [f12PromptEwayOnSave, setF12PromptEwayOnSave] = useState(true);

  const [showDispatchModal, setShowDispatchModal] = useState(false);
  const [deliveryNoteNo, setDeliveryNoteNo] = useState("");
  const [dispatchDocNo, setDispatchDocNo] = useState("");
  const [dispatchedThrough, setDispatchedThrough] = useState("");
  const [destination, setDestination] = useState("");
  const [carrierAgent, setCarrierAgent] = useState("");
  const [lrNo, setLrNo] = useState("");
  const [lrDate, setLrDate] = useState("");

  const resolvedPartyGlId =
    partyGroupAccounts.find((a) => a.id === partyGlId)?.id ??
    partyGroupAccounts[0]?.id ??
    accounts[0]?.id ??
    "";

  const partyGlBalance = useMemo(() => {
    const row = trialBalance.find((t) => t.accountId === resolvedPartyGlId);
    return row ? row.netBalance : 0;
  }, [trialBalance, resolvedPartyGlId]);

  const mainLedgerBalance = useMemo(() => {
    const row = trialBalance.find((t) => t.accountId === resolvedMainLedgerId);
    return row ? row.netBalance : 0;
  }, [trialBalance, resolvedMainLedgerId]);

  const filteredParties = useMemo(() => {
    const q = partyQuery.trim().toLowerCase();
    if (!q) return parties;
    return parties.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.phone || "").toLowerCase().includes(q) ||
        (p.gstin || "").toLowerCase().includes(q) ||
        (p.pan || "").toLowerCase().includes(q)
    );
  }, [parties, partyQuery]);

  // Sales/Purchase Item Rows
  const [rows, setRows] = useState<InvoiceItemRow[]>([
    {
      id: "row_1",
      description: "Enterprise Software & Consulting",
      godown: "Main Location",
      hsnCode: "998314",
      hsnDescription: "IT & Software Services",
      supplyType: "Services",
      taxabilityType: "Taxable",
      rateSource: "As per Masters/Company",
      natureOfTransaction: "System Inferred",
      qty: "1",
      unit: "pcs",
      rate: "50000",
      discountPct: "0",
      useCustomTaxable: false,
      customTaxableValue: "",
      gstRate: "18",
      cessRate: "0",
      isRcm: false,
    },
  ]);
  const [configRowId, setConfigRowId] = useState<string | null>(null);
  const [rowVerifyLoading, setRowVerifyLoading] = useState(false);
  const [rowVerifyResult, setRowVerifyResult] = useState<Record<string, unknown> | null>(null);

  // Journal Voucher Rows (F7: Dr / Cr multi-row Tally style!)
  const [jvRows, setJvRows] = useState<JournalDrCrRow[]>([
    { id: "jv_1", side: "Dr", accountId: accounts[0]?.id ?? "", amount: "1000", refNote: "" },
    { id: "jv_2", side: "Cr", accountId: accounts[1]?.id ?? accounts[0]?.id ?? "", amount: "1000", refNote: "" },
  ]);

  // Stock Journal Rows (F10: Transfer of Materials Source Consumption -> Destination Production)
  const [sjSourceRows, setSjSourceRows] = useState<StockTransferRow[]>([
    { id: "sjs_1", itemId: "", itemName: "", godown: "Main Location", qty: "1", rate: "0", unit: "pcs" },
  ]);
  const [sjDestRows, setSjDestRows] = useState<StockTransferRow[]>([
    { id: "sjd_1", itemId: "", itemName: "", godown: "Main Location", qty: "1", rate: "0", unit: "pcs" },
  ]);

  // Tally "List of Stock Items" Picker & Inline "Create Stock Item" Modal
  const [activeItemPickerRowId, setActiveItemPickerRowId] = useState<string | null>(null);
  const [showNewStockItemModal, setShowNewStockItemModal] = useState(false);
  const [newItemSku, setNewItemSku] = useState("");
  const [newItemName, setNewItemName] = useState("");
  const [newItemHsn, setNewItemHsn] = useState("8471");
  const [newItemGstRate, setNewItemGstRate] = useState("18");
  const [newItemUnit, setNewItemUnit] = useState("pcs");
  const [newItemOpeningQty, setNewItemOpeningQty] = useState("0");
  const [newItemRate, setNewItemRate] = useState("0");

  // Additional Ledgers (Freight + Output CGST/SGST/IGST + Round Off)
  const chargeLedgers = useMemo(
    () => accounts.filter((a) => a.account_group === "REVENUE" || a.account_group === "EXPENSE"),
    [accounts]
  );
  const taxLedgers = useMemo(
    () => accounts.filter((a) => a.account_group === "LIABILITY" || a.account_group === "ASSET"),
    [accounts]
  );
  const [freightLedgerId, setFreightLedgerId] = useState("");
  const [freightAmount, setFreightAmount] = useState("0");
  const [freightGstRate, setFreightGstRate] = useState("18");
  const [gstTaxLedgerId, setGstTaxLedgerId] = useState("");
  const [roundOff, setRoundOff] = useState("0");

  const resolvedGstLedgerId =
    taxLedgers.find((a) => a.id === gstTaxLedgerId)?.id ??
    taxLedgers.find((a) => a.name.toLowerCase().includes("gst"))?.id ??
    taxLedgers[0]?.id ??
    resolvedMainLedgerId;

  // Linked Docs / BYOS Drive
  const [showLinkedDocs, setShowLinkedDocs] = useState(false);
  const [uploadFiles, setUploadFiles] = useState<FileList | null>(null);
  const [shareDocUrl, setShareDocUrl] = useState("");
  const [shareDocName, setShareDocName] = useState("");

  // Inline Create/Modify Modals
  const [showNewSeriesModal, setShowNewSeriesModal] = useState(false);
  const [editingSeriesId, setEditingSeriesId] = useState<string | null>(null);
  const [newSeriesName, setNewSeriesName] = useState("");
  const [newSeriesPrefix, setNewSeriesPrefix] = useState("INO");
  const [newSeriesDocType, setNewSeriesDocType] = useState<VoucherSeries["docType"]>("TAX_INVOICE");

  const [showNewLedgerModal, setShowNewLedgerModal] = useState<null | "MAIN" | "FREIGHT" | "GST" | "PARTY_GL" | "JV">(null);
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [newLedgerName, setNewLedgerName] = useState("");
  const [newLedgerGroup, setNewLedgerGroup] = useState<"REVENUE" | "ASSET" | "LIABILITY" | "EXPENSE">("REVENUE");
  const [newLedgerSubGroup, setNewLedgerSubGroup] = useState("Sales Accounts");
  const [newLedgerCode, setNewLedgerCode] = useState("");
  const [newLedgerOpening, setNewLedgerOpening] = useState("0");

  const [showNewPartyModal, setShowNewPartyModal] = useState(false);
  const [editingPartyId, setEditingPartyId] = useState<string | null>(null);
  const [newPartyType, setNewPartyType] = useState<"CUSTOMER" | "VENDOR" | "BOTH">("CUSTOMER");
  const [newPartyName, setNewPartyName] = useState("");
  const [newPartyPhone, setNewPartyPhone] = useState("");
  const [newPartyEmail, setNewPartyEmail] = useState("");
  const [newPartyGstin, setNewPartyGstin] = useState("");
  const [newPartyPan, setNewPartyPan] = useState("");
  const [newPartyBankName, setNewPartyBankName] = useState("");
  const [newPartyBankAcc, setNewPartyBankAcc] = useState("");
  const [newPartyBankIfsc, setNewPartyBankIfsc] = useState("");
  const [newPartyCreditLimit, setNewPartyCreditLimit] = useState("500000");
  const [newPartyCreditStatus, setNewPartyCreditStatus] = useState<"ACTIVE" | "HOLD" | "BLOCKED">("ACTIVE");
  const [newPartyTerms, setNewPartyTerms] = useState("30");
  const [newPartyTds, setNewPartyTds] = useState(false);
  const [newPartyTcs, setNewPartyTcs] = useState(false);
  const [loadedAlterId, setLoadedAlterId] = useState<string | null>(null);

  // Save / E-Way Bill State
  const [busy, setBusy] = useState(false);
  const [savedInvoice, setSavedInvoice] = useState<{
    id: string;
    voucher_number: string;
    irn_no?: string;
    eway_bill_no?: string;
  } | null>(null);
  const [showEwbPanel, setShowEwbPanel] = useState(false);
  const [ewbVehicleNo, setEwbVehicleNo] = useState("DL01LAN0125");
  const [ewbDistanceKm, setEwbDistanceKm] = useState("25");
  const [ewbTransMode, setEwbTransMode] = useState<"1" | "2" | "3" | "4">("1");
  const [ewbResult, setEwbResult] = useState<string | null>(null);

  if (alteringVoucher && alteringVoucher.id !== loadedAlterId) {
    setLoadedAlterId(alteringVoucher.id);
    setPostingDate(alteringVoucher.posting_date);
    setPartyName(alteringVoucher.party_name || "");
    setPartyQuery(alteringVoucher.party_name || "");
    setPartyGstin(alteringVoucher.party_gstin || "");
    setNarration(alteringVoucher.narration || "");
    setPaymentTermsDays(String(alteringVoucher.payment_terms_days ?? 30));
    setSavedInvoice({
      id: alteringVoucher.id,
      voucher_number: alteringVoucher.voucher_number,
      irn_no: alteringVoucher.irn_no || undefined,
      eway_bill_no: alteringVoucher.eway_bill_no || undefined,
    });
    if (alteringVoucher.voucher_type === "JOURNAL" && alteringLines.length >= 2) {
      setJvRows(
        alteringLines.map((l, idx) => ({
          id: `alt_jv_${idx}_${l.id}`,
          side: Number(l.debit) > 0 ? "Dr" : "Cr",
          accountId: l.account_id,
          amount: String(Number(l.debit) > 0 ? Number(l.debit) : Number(l.credit)),
          refNote: l.item_description || l.description || "",
        }))
      );
    } else {
      const revAccIds = new Set(accounts.filter((a) => a.account_group === (isSales ? "REVENUE" : "EXPENSE")).map((a) => a.id));
      const itemLines = alteringLines.filter((l) => revAccIds.has(l.account_id) && Number(isSales ? l.credit : l.debit) > 0);
      if (itemLines.length > 0) {
        setMainLedgerId(itemLines[0].account_id);
        setRows(
          itemLines.map((l, idx) => ({
            id: `alt_${idx}_${l.id}`,
            description: l.item_description || l.description || "Supply Item",
            godown: "Main Location",
            hsnCode: l.hsn_code || "8471",
            hsnDescription: "",
            supplyType: "Goods",
            taxabilityType: Number(l.gst_rate) > 0 ? "Taxable" : "Exempt",
            rateSource: "As per Masters/Company",
            natureOfTransaction: "System Inferred",
            qty: "1",
            unit: "pcs",
            rate: String(Number(isSales ? l.credit : l.debit)),
            discountPct: "0",
            useCustomTaxable: false,
            customTaxableValue: "",
            gstRate: String(Number(l.gst_rate || 0)),
            cessRate: "0",
            isRcm: Boolean(l.is_rcm),
          }))
        );
      }
    }
  } else if (!alteringVoucher && loadedAlterId) {
    setLoadedAlterId(null);
  }

  const ownState = (currentEntity?.gstin ?? "").slice(0, 2);
  const partyState = partyGstin.trim().slice(0, 2);
  const isInterState =
    supplyMode === "INTER"
      ? true
      : supplyMode === "INTRA"
        ? false
        : Boolean(ownState && partyState && ownState !== partyState);
  const placeOfSupplyLabel = partyState
    ? `${partyState}-${GST_STATE_NAMES[partyState] ?? buyerState}`
    : buyerState || GST_STATE_NAMES[ownState] || "Delhi";

  const computed = useMemo(() => {
    const isBillOfSupply = !isGstActive || activeSeries.docType === "BILL_OF_SUPPLY";

    const rowDetails = rows.map((r) => {
      const qty = Math.max(0, Number(r.qty) || 0);
      const rawRate = Math.max(0, Number(r.rate) || 0);
      const disc = f12ShowDiscountCol ? Math.min(100, Math.max(0, Number(r.discountPct) || 0)) : 0;
      const isRowExempt = isBillOfSupply || r.taxabilityType !== "Taxable";
      const gstPct = isRowExempt ? 0 : Math.max(0, Number(r.gstRate) || 0);
      const cessPct = isRowExempt ? 0 : Math.max(0, Number(r.cessRate) || 0);
      const rate =
        f12RateInclusiveTax && gstPct + cessPct > 0
          ? Number((rawRate / (1 + (gstPct + cessPct) / 100)).toFixed(4))
          : rawRate;
      const txValue = Number((qty * rate * (1 - disc / 100)).toFixed(2));
      const taxableValue = r.useCustomTaxable
        ? Math.max(0, Number(r.customTaxableValue) || 0)
        : txValue;
      const gstOnlyAmt = Number(((taxableValue * gstPct) / 100).toFixed(2));
      const cessAmt = Number(((taxableValue * cessPct) / 100).toFixed(2));
      const gstAmt = Number((gstOnlyAmt + cessAmt).toFixed(2));
      const igstAmt = isInterState ? gstOnlyAmt : 0;
      const cgstAmt = isInterState ? 0 : Number((gstOnlyAmt / 2).toFixed(2));
      const sgstAmt = isInterState ? 0 : Number((gstOnlyAmt - cgstAmt).toFixed(2));
      const lineReceivable = Number((txValue + (r.isRcm ? 0 : gstAmt)).toFixed(2));
      return {
        ...r,
        qtyNum: qty,
        rateNum: rate,
        txValue,
        taxableValue,
        gstPct,
        cessPct,
        cessAmt,
        gstAmt,
        igstAmt,
        cgstAmt,
        sgstAmt,
        lineReceivable,
      };
    });

    const totalQty = rowDetails.reduce((s, r) => s + r.qtyNum, 0);
    const goodsTxTotal = Number(rowDetails.reduce((s, r) => s + r.txValue, 0).toFixed(2));
    const goodsTaxableTotal = Number(rowDetails.reduce((s, r) => s + r.taxableValue, 0).toFixed(2));
    const freightVal = Math.max(0, Number(freightAmount) || 0);
    const freightTax = isBillOfSupply
      ? 0
      : Number(((freightVal * (Number(freightGstRate) || 0)) / 100).toFixed(2));

    const itemNonRcmGst = Number(
      rowDetails.filter((r) => !r.isRcm).reduce((s, r) => s + r.gstAmt, 0).toFixed(2)
    );
    const rcmGstTotal = Number(
      rowDetails.filter((r) => r.isRcm).reduce((s, r) => s + r.gstAmt, 0).toFixed(2)
    );
    const invoiceGstTotal = Number((itemNonRcmGst + freightTax).toFixed(2));

    const igstTotal = isInterState ? invoiceGstTotal : 0;
    const cgstTotal = isInterState ? 0 : Number((invoiceGstTotal / 2).toFixed(2));
    const sgstTotal = isInterState ? 0 : Number((invoiceGstTotal - cgstTotal).toFixed(2));

    const roundVal = Number(roundOff) || 0;
    const grandTotal = Number((goodsTxTotal + freightVal + invoiceGstTotal + roundVal).toFixed(2));
    const tdsVal = Number(((goodsTaxableTotal * (Number(tdsRate) || 0)) / 100).toFixed(2));

    return {
      isBillOfSupply,
      rowDetails,
      totalQty,
      goodsTxTotal,
      goodsTaxableTotal,
      freightVal,
      freightTax,
      invoiceGstTotal,
      rcmGstTotal,
      igstTotal,
      cgstTotal,
      sgstTotal,
      roundVal,
      grandTotal,
      tdsVal,
    };
  }, [rows, freightAmount, freightGstRate, roundOff, tdsRate, isGstActive, activeSeries.docType, isInterState, f12ShowDiscountCol, f12RateInclusiveTax]);

  const jvTotals = useMemo(() => {
    const dr = Number(
      jvRows.filter((r) => r.side === "Dr").reduce((s, r) => s + (Number(r.amount) || 0), 0).toFixed(2)
    );
    const cr = Number(
      jvRows.filter((r) => r.side === "Cr").reduce((s, r) => s + (Number(r.amount) || 0), 0).toFixed(2)
    );
    return { dr, cr, balanced: dr > 0 && Math.abs(dr - cr) < 0.01 };
  }, [jvRows]);

  function selectExistingParty(p: PartyProfile) {
    setSelectedPartyId(p.id);
    setPartyName(p.name);
    setPartyQuery(p.name);
    setPartyGstin(p.gstin ?? "");
    setPartyPan(p.pan ?? "");
    setPaymentTermsDays(String(p.payment_terms_days ?? 30));
    const st = (p.gstin ?? "").slice(0, 2);
    if (st && GST_STATE_NAMES[st]) {
      setBuyerState(GST_STATE_NAMES[st]);
      setConsigneeState(GST_STATE_NAMES[st]);
    }
    setBuyerRegType(p.gstin ? "Regular" : "Unregistered");
    const matchedAcc = accounts.find((a) =>
      a.name.toLowerCase().includes(p.name.toLowerCase())
    );
    if (matchedAcc) {
      setPartyGlId(matchedAcc.id);
    }
    setPartyDropdownOpen(false);
    if (f12ProvideDispatch) {
      setShowDispatchModal(true);
    }
  }

  function updateRow(id: string, patch: Partial<InvoiceItemRow>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  function openItemGstVerifyPopup(rowId: string) {
    setRowVerifyResult(null);
    setConfigRowId(rowId);
  }

  async function handleVerifyRowGst(row: InvoiceItemRow) {
    if (!currentEntity) return;
    setRowVerifyLoading(true);
    try {
      const txVal = (Number(row.qty) || 0) * (Number(row.rate) || 0);
      const assessable = row.useCustomTaxable ? Number(row.customTaxableValue) || txVal : txVal;
      const [hsnRes, orchRes] = await Promise.all([
        fetch("/api/gst/hsn-suggest", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: row.description || row.hsnCode }),
        }),
        fetch("/api/ml/orchestrate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            itemOrNarration: `${row.description} HSN ${row.hsnCode}`,
            voucherType,
            amount: assessable,
            paymentMode: "BANK",
            hasPan: Boolean(partyPan.trim()),
            isGstEntity: isGstActive,
            isInterState,
            vehicleNo: ewbVehicleNo,
          }),
        }),
      ]);
      const hsnJson = await hsnRes.json();
      const orchJson = await orchRes.json();
      setRowVerifyResult({
        topHsnSuggestion: hsnJson.suggestions?.[0] ?? null,
        gstAdvice: orchJson.gst ?? null,
        tds: orchJson.tds ?? null,
      });
    } catch {
      setRowVerifyResult({ error: "Unable to verify row GST right now." });
    } finally {
      setRowVerifyLoading(false);
    }
  }

  async function suggestHsnForRow(row: InvoiceItemRow) {
    if (!row.description.trim()) return;
    try {
      const res = await fetch("/api/gst/hsn-suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: row.description }),
      });
      const json = await res.json();
      const top = json.suggestions?.[0];
      if (top) {
        updateRow(row.id, {
          hsnCode: top.code,
          gstRate: String(top.gstRate),
        });
        onStatus(`ML HSN Suggest: ${top.code} (${top.gstRate}% GST) — ${top.description}`);
      }
    } catch {
      /* ignore */
    }
  }

  async function handleCreateVoucherSeries(e: React.FormEvent) {
    e.preventDefault();
    if (!newSeriesName.trim() || !newSeriesPrefix.trim()) return;
    if (editingSeriesId) {
      const updatedObj: VoucherSeries = {
        id: editingSeriesId,
        name: newSeriesName.trim(),
        prefix: newSeriesPrefix.trim().toUpperCase(),
        docType: newSeriesDocType,
      };
      setCustomSeries((prev) => {
        const exists = prev.some((s) => s.id === editingSeriesId);
        return exists ? prev.map((s) => (s.id === editingSeriesId ? updatedObj : s)) : [...prev, updatedObj];
      });
      setEditingSeriesId(null);
      setNewSeriesName("");
      setShowNewSeriesModal(false);
      onStatus(`Modified Voucher Series "${updatedObj.name}" (${updatedObj.prefix})`);
      return;
    }
    const id = `custom_${Date.now()}`;
    const created: VoucherSeries = {
      id,
      name: newSeriesName.trim(),
      prefix: newSeriesPrefix.trim().toUpperCase(),
      docType: newSeriesDocType,
    };
    setCustomSeries((prev) => [...prev, created]);
    setSelectedSeriesId(id);
    setNewSeriesName("");
    setShowNewSeriesModal(false);
    onStatus(`Created Sales Voucher Series "${created.name}" (${created.prefix})`);
  }

  function openEditLedgerModal(slot: "MAIN" | "FREIGHT" | "GST" | "PARTY_GL" | "JV", accId: string) {
    const acc = accounts.find((a) => a.id === accId);
    if (!acc) return;
    setEditingAccountId(acc.id);
    setNewLedgerName(acc.name);
    setNewLedgerCode(acc.gl_code);
    setNewLedgerGroup((acc.account_group as typeof newLedgerGroup) || "REVENUE");
    setNewLedgerSubGroup(acc.sub_group || "General");
    setNewLedgerOpening(String(acc.opening_balance ?? "0"));
    setShowNewLedgerModal(slot);
  }

  async function handleCreateLedger(e: React.FormEvent) {
    e.preventDefault();
    if (!currentEntity || !newLedgerName.trim()) return;
    setBusy(true);
    onError(null);
    try {
      const isEdit = Boolean(editingAccountId);
      const res = await fetch("/api/accounting/accounts", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isEdit ? { accountId: editingAccountId } : {}),
          tenantId,
          entityId: currentEntity.id,
          name: newLedgerName.trim(),
          glCode: newLedgerCode.trim(),
          accountGroup: newLedgerGroup,
          subGroup: newLedgerSubGroup.trim() || "General",
          openingBalance: Number(newLedgerOpening) || 0,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to save ledger");
      const savedAccId = json.account.id as string;
      await onReloadWorkspace();
      if (showNewLedgerModal === "MAIN") setMainLedgerId(savedAccId);
      if (showNewLedgerModal === "FREIGHT") setFreightLedgerId(savedAccId);
      if (showNewLedgerModal === "GST") setGstTaxLedgerId(savedAccId);
      if (showNewLedgerModal === "PARTY_GL") setPartyGlId(savedAccId);
      setEditingAccountId(null);
      setNewLedgerName("");
      setNewLedgerCode("");
      setNewLedgerOpening("0");
      setShowNewLedgerModal(null);
      onStatus(`${isEdit ? "Modified" : "Created"} Ledger "${json.account.gl_code} — ${json.account.name}"`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Ledger save failed");
    } finally {
      setBusy(false);
    }
  }

  function openCreatePartyModal() {
    setEditingPartyId(null);
    setNewPartyType(isSales ? "CUSTOMER" : "VENDOR");
    setNewPartyName(partyQuery);
    setNewPartyPhone("");
    setNewPartyEmail("");
    setNewPartyGstin("");
    setNewPartyPan("");
    setNewPartyBankName("");
    setNewPartyBankAcc("");
    setNewPartyBankIfsc("");
    setNewPartyCreditLimit("500000");
    setNewPartyCreditStatus("ACTIVE");
    setNewPartyTerms("30");
    setNewPartyTds(false);
    setNewPartyTcs(false);
    setShowNewPartyModal(true);
  }

  function openEditSelectedPartyModal() {
    const p = parties.find((x) => x.id === selectedPartyId);
    if (!p) return;
    setEditingPartyId(p.id);
    setNewPartyType((p.party_type as typeof newPartyType) || "CUSTOMER");
    setNewPartyName(p.name);
    setNewPartyPhone(p.phone ?? "");
    setNewPartyEmail(p.email ?? "");
    setNewPartyGstin(p.gstin ?? "");
    setNewPartyPan(p.pan ?? "");
    setNewPartyBankName(p.bank_name ?? "");
    setNewPartyBankAcc(p.bank_account_no ?? "");
    setNewPartyBankIfsc(p.bank_ifsc ?? "");
    setNewPartyCreditLimit(String(p.credit_limit ?? "500000"));
    setNewPartyCreditStatus((p.credit_status as typeof newPartyCreditStatus) || "ACTIVE");
    setNewPartyTerms(String(p.payment_terms_days ?? 30));
    setNewPartyTds(Boolean(p.tds_applicable));
    setNewPartyTcs(Boolean(p.tcs_applicable));
    setShowNewPartyModal(true);
  }

  async function handleFetchPartyByGstin() {
    const clean = newPartyGstin.trim().toUpperCase();
    if (clean.length !== 15) {
      onError("Enter valid 15-character GSTIN to fetch taxpayer details.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/gst/lookup?gstin=${encodeURIComponent(clean)}`);
      const json = await res.json();
      if (json.legalName || json.tradeName) {
        setNewPartyName(json.tradeName || json.legalName);
      }
      setNewPartyPan(clean.slice(2, 12));
      onStatus(`Fetched GSTIN details: ${json.tradeName || json.legalName || clean}`);
    } catch {
      setNewPartyPan(clean.slice(2, 12));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreatePartyInline(e: React.FormEvent) {
    e.preventDefault();
    if (!currentEntity || !newPartyName.trim()) return;
    setBusy(true);
    onError(null);
    try {
      const isEdit = Boolean(editingPartyId);
      const res = await fetch("/api/accounting/parties", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isEdit ? { partyId: editingPartyId } : {}),
          tenantId,
          entityId: currentEntity.id,
          partyType: newPartyType,
          name: newPartyName.trim(),
          phone: newPartyPhone.trim(),
          email: newPartyEmail.trim(),
          gstin: newPartyGstin.trim().toUpperCase(),
          pan: newPartyPan.trim().toUpperCase(),
          bankName: newPartyBankName.trim(),
          bankAccountNo: newPartyBankAcc.trim(),
          bankIfsc: newPartyBankIfsc.trim().toUpperCase(),
          creditLimit: Number(newPartyCreditLimit) || 500000,
          creditStatus: newPartyCreditStatus,
          paymentTermsDays: Number(newPartyTerms) || 30,
          tdsApplicable: newPartyTds,
          tcsApplicable: newPartyTcs,
          createGlAccount: !isEdit,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Party save failed");
      await onReloadWorkspace();
      selectExistingParty(json.party);
      setEditingPartyId(null);
      setShowNewPartyModal(false);
      onStatus(`${isEdit ? "Modified" : "Created"} Party & Ledger "${json.party.name}"!`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save party");
    } finally {
      setBusy(false);
    }
  }

  const sjTotals = useMemo(() => {
    const sourceTotal = Number(
      sjSourceRows.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.rate) || 0), 0).toFixed(2)
    );
    const destTotal = Number(
      sjDestRows.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.rate) || 0), 0).toFixed(2)
    );
    return { sourceTotal, destTotal };
  }, [sjSourceRows, sjDestRows]);

  async function handleCreateStockItemInline(e: React.FormEvent) {
    e.preventDefault();
    if (!currentEntity || !newItemName.trim()) return;
    setBusy(true);
    onError(null);
    try {
      const sku =
        newItemSku.trim().toUpperCase() ||
        `${newItemName.trim().slice(0, 6).replace(/[^A-Z0-9]/gi, "").toUpperCase() || "SKU"}-${Date.now().toString().slice(-4)}`;
      const res = await fetch("/api/accounting/inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_item",
          tenantId,
          entityId: currentEntity.id,
          sku,
          name: newItemName.trim(),
          hsnCode: newItemHsn.trim() || "8471",
          gstRate: Number(newItemGstRate) || 18,
          unit: newItemUnit.trim() || "pcs",
          openingQty: Number(newItemOpeningQty) || 0,
          unitCost: Number(newItemRate) || 0,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to create Stock Item");
      await onReloadWorkspace();
      const targetRowId = activeItemPickerRowId;
      if (targetRowId) {
        updateRow(targetRowId, {
          description: newItemName.trim(),
          hsnCode: newItemHsn.trim() || "8471",
          gstRate: String(Number(newItemGstRate) || 18),
          unit: newItemUnit.trim() || "pcs",
          rate: String(Number(newItemRate) || 0),
        });
      }
      setShowNewStockItemModal(false);
      setActiveItemPickerRowId(null);
      onStatus(`Created Stock Item "${newItemName.trim()}" (${sku}) in Masters!`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to create stock item");
    } finally {
      setBusy(false);
    }
  }

  async function handlePostStockJournal() {
    if (!currentEntity) return;
    const validSrc = sjSourceRows.filter((r) => r.itemName.trim() && Number(r.qty) > 0);
    const validDst = sjDestRows.filter((r) => r.itemName.trim() && Number(r.qty) > 0);
    if (validSrc.length === 0 && validDst.length === 0) {
      onError("Enter at least one Source (Consumption) or Destination (Production) item row.");
      return;
    }
    const amt = Math.max(sjTotals.destTotal, sjTotals.sourceTotal, 0);
    setBusy(true);
    onError(null);
    try {
      for (const s of validSrc) {
        if (s.itemId) {
          await fetch("/api/accounting/inventory", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "post_movement",
              tenantId,
              entityId: currentEntity.id,
              itemId: s.itemId,
              movementType: "OUTWARD",
              qty: Number(s.qty),
              unitCost: Number(s.rate) || 0,
              movementDate: postingDate,
              referenceNote: `Stock Journal Out (${s.godown})`,
              allowNegativeStock: true,
            }),
          });
        }
      }
      for (const d of validDst) {
        if (d.itemId) {
          await fetch("/api/accounting/inventory", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "post_movement",
              tenantId,
              entityId: currentEntity.id,
              itemId: d.itemId,
              movementType: "INWARD",
              qty: Number(d.qty),
              unitCost: Number(d.rate) || 0,
              movementDate: postingDate,
              referenceNote: `Stock Journal In (${d.godown})`,
              allowNegativeStock: true,
            }),
          });
        }
      }
      if (amt > 0 && accounts.length >= 1) {
        const assetAcc = accounts.find((a) => a.account_group === "ASSET")?.id ?? accounts[0].id;
        const expAcc = accounts.find((a) => a.account_group === "EXPENSE")?.id ?? accounts[1]?.id ?? assetAcc;
        const res = await fetch("/api/accounting/vouchers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId,
            entityId: currentEntity.id,
            voucherType: "MANUFACTURING",
            voucherPrefix: "SJ",
            postingDate,
            narration:
              narration ||
              `Transfer of Materials: Consumed [${validSrc.map((x) => `${x.itemName} ${x.qty}`).join(", ")}] -> Produced [${validDst.map((x) => `${x.itemName} ${x.qty}`).join(", ")}]`,
            partyName: "Stock Transfer / Production",
            taxableAmount: amt,
            gstAmount: 0,
            tdsAmount: 0,
            lines: [
              {
                accountId: assetAcc,
                debit: amt,
                credit: 0,
                itemDescription: validDst[0]?.itemName || "Production Stock",
                description: "Destination (Production)",
              },
              {
                accountId: expAcc,
                debit: 0,
                credit: amt,
                itemDescription: validSrc[0]?.itemName || "Consumption Stock",
                description: "Source (Consumption)",
              },
            ],
          }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? "Failed to post Stock Journal");
        setSavedInvoice({ id: json.voucher.id, voucher_number: json.voucher.voucher_number });
        onStatus(`Accepted Stock Journal ${json.voucher.voucher_number} (₹${formatInr(amt)})`);
      } else {
        onStatus("Accepted Stock Journal quantity movements!");
      }
      await onReloadWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Stock Journal failed");
    } finally {
      setBusy(false);
    }
  }

  async function handlePostJournal() {
    if (!currentEntity) return;
    if (!jvTotals.balanced) {
      onError(`Journal imbalance: Total Debit (₹${jvTotals.dr}) must equal Total Credit (₹${jvTotals.cr}).`);
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const lines = jvRows.map((r) => ({
        accountId: r.accountId || accounts[0]?.id,
        debit: r.side === "Dr" ? Number(r.amount) || 0 : 0,
        credit: r.side === "Cr" ? Number(r.amount) || 0 : 0,
        hsnCode: "",
        gstRate: 0,
        isRcm: false,
        itemDescription: r.refNote,
        description: r.refNote || narration || "Journal Adjustment",
      }));
      const isAlter = Boolean(alteringVoucher);
      const res = await fetch("/api/accounting/vouchers", {
        method: isAlter ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isAlter ? { voucherId: alteringVoucher!.id } : { voucherType: "JOURNAL", voucherPrefix: "JRN" }),
          tenantId,
          entityId: currentEntity.id,
          postingDate,
          narration: narration || (referenceNo ? `Ref: ${referenceNo}` : "Journal Voucher"),
          partyName: accounts.find((a) => a.id === jvRows[0]?.accountId)?.name ?? "Journal",
          taxableAmount: jvTotals.dr,
          gstAmount: 0,
          tdsAmount: 0,
          lines,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to post Journal");
      setSavedInvoice({ id: json.voucher.id, voucher_number: json.voucher.voucher_number });
      if (isAlter) onCancelAlter?.();
      onStatus(`${isAlter ? "Updated" : "Posted"} Tally Journal Voucher ${json.voucher.voucher_number} (₹${formatInr(jvTotals.dr)})`);
      await onReloadWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Journal error");
    } finally {
      setBusy(false);
    }
  }

  async function handlePostInvoice() {
    if (isJournal) {
      await handlePostJournal();
      return;
    }
    if (isStockJournal) {
      await handlePostStockJournal();
      return;
    }
    if (!currentEntity || !resolvedMainLedgerId || !resolvedPartyGlId) {
      onError("Please select Sales/Purchase Ledger and Party A/c first.");
      return;
    }
    if (computed.grandTotal <= 0) {
      onError("Invoice Grand Total must be greater than ₹0.");
      return;
    }
    setBusy(true);
    onError(null);

    try {
      const lines: Array<{
        accountId: string;
        debit: number;
        credit: number;
        hsnCode: string;
        gstRate: number;
        isRcm: boolean;
        itemDescription: string;
        description: string;
      }> = [];

      lines.push({
        accountId: resolvedPartyGlId,
        debit: isSales ? computed.grandTotal : 0,
        credit: isSales ? 0 : computed.grandTotal,
        hsnCode: computed.rowDetails[0]?.hsnCode ?? "",
        gstRate: computed.rowDetails[0]?.gstPct ?? 0,
        isRcm: computed.rcmGstTotal > 0,
        itemDescription: partyName || activeSeries.name,
        description: `${activeSeries.name}: ${partyName || "Party A/c"}`,
      });

      for (const r of computed.rowDetails) {
        if (r.txValue <= 0) continue;
        lines.push({
          accountId: resolvedMainLedgerId,
          debit: isSales ? 0 : r.txValue,
          credit: isSales ? r.txValue : 0,
          hsnCode: r.hsnCode,
          gstRate: r.gstPct,
          isRcm: r.isRcm,
          itemDescription: r.description,
          description: `${r.description || "Item"} (${r.godown}, HSN ${r.hsnCode}, Taxable ₹${r.taxableValue})`,
        });
      }

      if (computed.freightVal > 0) {
        const fAcc = freightLedgerId || resolvedMainLedgerId;
        lines.push({
          accountId: fAcc,
          debit: isSales ? 0 : computed.freightVal,
          credit: isSales ? computed.freightVal : 0,
          hsnCode: "9965",
          gstRate: Number(freightGstRate) || 0,
          isRcm: false,
          itemDescription: "Freight & Charges",
          description: "Freight / Packing Charges",
        });
      }

      if (computed.invoiceGstTotal > 0) {
        lines.push({
          accountId: resolvedGstLedgerId,
          debit: isSales ? 0 : computed.invoiceGstTotal,
          credit: isSales ? computed.invoiceGstTotal : 0,
          hsnCode: "",
          gstRate: 0,
          isRcm: false,
          itemDescription: isInterState ? "IGST" : "CGST + SGST",
          description: `${isSales ? "Output" : "Input"} GST (${isInterState ? "IGST" : "CGST+SGST"})`,
        });
      }

      const curDr = lines.reduce((s, l) => s + l.debit, 0);
      const curCr = lines.reduce((s, l) => s + l.credit, 0);
      const diff = Number((curDr - curCr).toFixed(2));
      if (Math.abs(diff) > 0.001) {
        lines.push({
          accountId: resolvedMainLedgerId,
          debit: diff < 0 ? Math.abs(diff) : 0,
          credit: diff > 0 ? diff : 0,
          hsnCode: "",
          gstRate: 0,
          isRcm: false,
          itemDescription: "Round Off",
          description: "Invoice Round Off Adjustment",
        });
      }

      const isAlter = Boolean(alteringVoucher);
      const res = await fetch("/api/accounting/vouchers", {
        method: isAlter ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isAlter ? { voucherId: alteringVoucher!.id } : { voucherType, voucherPrefix: activeSeries.prefix, generateEwayBill: false }),
          tenantId,
          entityId: currentEntity.id,
          postingDate,
          paymentTermsDays: Number(paymentTermsDays) || 30,
          narration:
            narration ||
            `${activeSeries.name}${referenceNo ? ` | Ref: ${referenceNo}` : ""}${lrNo ? ` | LR: ${lrNo}` : ""} — ${computed.rowDetails.map((r) => r.description).filter(Boolean).join(", ")}`,
          partyName: partyName || "Cash / Counter Customer",
          partyGstin: isGstActive ? partyGstin : "",
          partyPan,
          taxableAmount: computed.goodsTaxableTotal + computed.freightVal,
          gstAmount: computed.invoiceGstTotal,
          tdsAmount: computed.tdsVal,
          tdsSection,
          lines,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to save invoice");

      const createdVoucher = json.voucher as { id: string; voucher_number: string };
      setSavedInvoice({
        id: createdVoucher.id,
        voucher_number: createdVoucher.voucher_number,
      });
      if (isAlter) {
        onCancelAlter?.();
      }
      if (isGstActive && f12PromptEwayOnSave && computed.grandTotal >= 50000) {
        setShowEwbPanel(true);
      }

      if (uploadFiles && uploadFiles.length > 0) {
        const fd = new FormData();
        fd.set("tenantId", tenantId);
        fd.set("entityId", currentEntity.id);
        fd.set("voucherId", createdVoucher.id);
        fd.set("provider", "GOOGLE_DRIVE");
        Array.from(uploadFiles).forEach((f) => fd.append("files", f));
        await fetch("/api/byos/attach", { method: "POST", body: fd });
      } else if (shareDocName && shareDocUrl) {
        await fetch("/api/byos/attach", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId,
            entityId: currentEntity.id,
            voucherId: createdVoucher.id,
            attachments: [
              {
                provider: "GOOGLE_DRIVE",
                fileName: shareDocName,
                webViewLink: shareDocUrl,
                folderPath: `/Accounting_Docs/FY_2026-27/${currentEntity.company_code}`,
              },
            ],
          }),
        });
      }

      onStatus(`Accepted & Saved ${createdVoucher.voucher_number} to Double-Entry Ledger!`);
      await onReloadWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Invoice save failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateEwayBill() {
    if (!currentEntity) return;
    setBusy(true);
    onError(null);
    setEwbResult(null);
    try {
      const invNo =
        savedInvoice?.voucher_number ??
        lastPostedVoucher?.voucher_number ??
        `${activeSeries.prefix}-DRAFT`;
      const parts = postingDate.split("-");
      const docDate = parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : "06/12/2026";
      const fromState = Number((currentEntity.gstin ?? "").slice(0, 2)) || 27;
      const toState = Number(partyGstin.slice(0, 2)) || fromState;
      const avgGstRate = computed.rowDetails[0]?.gstPct || 18;

      const res = await fetch("/api/gst/gsp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "ewaybill_generate",
          entityId: currentEntity.id,
          supplyType: isSales ? "O" : "I",
          docType: activeSeries.docType === "DELIVERY_CHALLAN" ? "CHL" : activeSeries.docType === "BILL_OF_SUPPLY" ? "BIL" : "INV",
          docNo: invNo,
          docDate,
          fromGstin: currentEntity.gstin || "00AAAAA0000A1ZT",
          fromTrdName: currentEntity.name,
          fromStateCode: fromState,
          toGstin: partyGstin || "00AAAAA0000A1ZT",
          toTrdName: partyName || "Buyer Enterprise",
          toStateCode: toState,
          transMode: ewbTransMode,
          transDistance: Number(ewbDistanceKm) || 25,
          vehicleNo: ewbVehicleNo.toUpperCase(),
          itemName: computed.rowDetails[0]?.description || "Goods",
          hsnCode: Number(computed.rowDetails[0]?.hsnCode) || 8471,
          quantity: computed.rowDetails[0]?.qtyNum || 1,
          unit: computed.rowDetails[0]?.unit || "NOS",
          taxableAmount: computed.goodsTaxableTotal,
          gstRate: avgGstRate,
          testMode: true,
        }),
      });
      const json = await res.json();
      const ewbNo =
        json.gspResponse?.ewayBillNo ??
        json.gspResponse?.data?.ewayBillNo ??
        `EWB-${Date.now().toString().slice(-8)}`;
      setEwbResult(`e-Way Bill Generated: ${ewbNo} (${ewbVehicleNo.toUpperCase()})`);

      const targetVoucherId = savedInvoice?.id ?? lastPostedVoucher?.id;
      if (targetVoucherId) {
        await fetch("/api/accounting/vouchers", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId,
            voucherId: targetVoucherId,
            ewayBillNo: String(ewbNo),
          }),
        });
        setSavedInvoice((prev) =>
          prev ? { ...prev, eway_bill_no: String(ewbNo) } : prev
        );
        await onReloadWorkspace();
      }
      onStatus(`E-Way Bill ${ewbNo} generated and attached to ${invNo}!`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "E-Way Bill generation failed");
    } finally {
      setBusy(false);
    }
  }

  function handleDownloadPdf() {
    const invNo =
      savedInvoice?.voucher_number ??
      lastPostedVoucher?.voucher_number ??
      `${activeSeries.prefix}-PREVIEW`;
    const ewbNo = savedInvoice?.eway_bill_no || lastPostedVoucher?.eway_bill_no || "";
    const salesLedgerName = accounts.find((a) => a.id === resolvedMainLedgerId)?.name ?? "Sales";
    const isThermal = invoiceFormat === "thermal";
    const isModern = invoiceFormat === "modern";
    const isMinimal = invoiceFormat === "minimal";

    const effShipName = sameAsBuyer ? partyName : consigneeName || partyName;
    const effShipAddr = sameAsBuyer ? buyerAddress : consigneeAddress || buyerAddress;
    const effShipState = sameAsBuyer ? buyerState : consigneeState || buyerState;
    const effShipPin = sameAsBuyer ? buyerPincode : consigneePincode || buyerPincode;
    const effShipGstin = sameAsBuyer ? partyGstin : consigneeGstin || partyGstin;

    const accent = isModern ? "#2b5c8f" : isMinimal ? "#111827" : "#065f46";
    const rowsHtml = computed.rowDetails
      .map(
        (r, i) => `
      <tr>
        <td style="text-align:center">${i + 1}</td>
        <td>
          <strong>${r.description || "Supply Item"}</strong>
          ${r.useCustomTaxable ? `<div style="font-size:10px;color:#b45309">Sec 15 Custom Valuation: ₹${formatInr(r.taxableValue)} (Tx: ₹${formatInr(r.txValue)})</div>` : ""}
          ${r.isRcm ? `<div style="font-size:10px;color:#be123c">Reverse Charge (RCM Sec 9(3)) — Tax payable by recipient</div>` : ""}
        </td>
        <td style="text-align:center;font-family:monospace">${r.hsnCode}</td>
        <td style="text-align:right">${r.qtyNum} ${r.unit}</td>
        <td style="text-align:right">₹${formatInr(r.rateNum)}</td>
        <td style="text-align:right">₹${formatInr(r.taxableValue)}</td>
        <td style="text-align:center">${r.gstPct}%</td>
        <td style="text-align:right">${r.isRcm ? "RCM" : `₹${formatInr(r.gstAmt)}`}</td>
        <td style="text-align:right;font-weight:700">₹${formatInr(r.lineReceivable)}</td>
      </tr>`
      )
      .join("");

    const win = window.open("", "_blank", isThermal ? "width=420,height=780" : "width=960,height=860");
    if (!win) {
      onError("Please allow pop-ups in browser to print/download PDF invoice.");
      return;
    }

    win.document.write(`<!doctype html>
<html>
<head>
  <title>${activeSeries.name} - ${invNo}</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; margin: ${isThermal ? "10px" : "24px"}; color: #111827; font-size: ${isThermal ? "11px" : "12px"}; }
    .sheet { max-width: ${isThermal ? "340px" : "860px"}; margin: 0 auto; border: ${isMinimal ? "1px solid #111" : `2px solid ${accent}`}; padding: ${isThermal ? "10px" : "20px"}; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid ${accent}; padding-bottom: 12px; margin-bottom: 12px; ${isModern ? `background:${accent};color:#fff;padding:14px;border-radius:6px;` : ""} }
    .badge { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; padding: 3px 8px; border: 1px solid currentColor; border-radius: 4px; }
    .grid3 { display: grid; grid-template-columns: ${isThermal ? "1fr" : "1fr 1fr 1fr"}; gap: 10px; margin-bottom: 14px; }
    .box { border: 1px solid #d1d5db; padding: 9px; border-radius: 4px; background: #f9fafb; font-size: 11px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 14px; }
    th, td { border: 1px solid #d1d5db; padding: ${isThermal ? "4px" : "7px 8px"}; }
    th { background: ${isMinimal ? "#f3f4f6" : accent}; color: ${isMinimal ? "#111827" : "#ffffff"}; font-size: 11px; text-align: left; }
    .totals { display: flex; justify-content: flex-end; }
    .totals table { width: ${isThermal ? "100%" : "360px"}; }
    .grand { font-size: 14px; font-weight: 700; background: #ecfdf5; }
    .words { border: 1px dashed #9ca3af; padding: 8px 10px; margin: 10px 0; font-size: 11px; background: #fafafa; }
    .footer { display: flex; justify-content: space-between; margin-top: 24px; font-size: 11px; color: #374151; }
    @media print { .no-print { display: none; } body { margin: 0; } .sheet { border-width: 1px; } }
  </style>
</head>
<body>
  <div class="no-print" style="text-align:right;margin-bottom:10px;">
    <button onclick="window.print()" style="padding:8px 14px;background:${accent};color:#fff;border:none;border-radius:6px;cursor:pointer;font-weight:700;">Print / Save as PDF</button>
  </div>
  <div class="sheet">
    <div class="header">
      <div>
        <div style="font-size:18px;font-weight:700">${currentEntity?.name ?? "Company"}</div>
        <div style="font-size:11px;margin-top:2px">Branch: ${currentEntity?.branch_name ?? "HQ"} (${currentEntity?.company_code ?? ""})</div>
        <div style="font-size:11px">GSTIN: <strong>${currentEntity?.gstin || "UNREGISTERED"}</strong> | PAN: ${currentEntity?.gstin && currentEntity.gstin.length >= 12 ? currentEntity.gstin.slice(2, 12) : currentEntity?.tan_number || "-"}</div>
      </div>
      <div style="text-align:right">
        <span class="badge">${activeSeries.name}</span>
        <div style="margin-top:6px;font-family:monospace;font-size:13px;font-weight:700">${invNo}</div>
        <div>Date: ${postingDate}</div>
        ${ewbNo ? `<div style="font-family:monospace;font-size:11px">EWB: ${ewbNo}</div>` : ""}
      </div>
    </div>

    <div class="grid3">
      <div class="box">
        <div style="font-size:10px;color:#6b7280;text-transform:uppercase;font-weight:700">Buyer (Bill To)</div>
        <div style="font-size:12px;font-weight:700;margin-top:2px">${partyName || "Counter / Cash Customer"}</div>
        ${buyerAddress ? `<div>${buyerAddress}</div>` : ""}
        <div>${buyerState} ${buyerPincode ? `- ${buyerPincode}` : ""}</div>
        <div>GSTIN: <strong>${partyGstin || "Unregistered"}</strong> (${buyerRegType})</div>
        <div>Place of Supply: <strong>${placeOfSupplyLabel}</strong></div>
      </div>
      <div class="box">
        <div style="font-size:10px;color:#6b7280;text-transform:uppercase;font-weight:700">Consignee (Ship To)</div>
        <div style="font-size:12px;font-weight:700;margin-top:2px">${effShipName || "Same as Buyer"}</div>
        ${effShipAddr ? `<div>${effShipAddr}</div>` : ""}
        <div>${effShipState} ${effShipPin ? `- ${effShipPin}` : ""}</div>
        <div>GSTIN: <strong>${effShipGstin || "Unregistered"}</strong></div>
      </div>
      <div class="box">
        <div style="font-size:10px;color:#6b7280;text-transform:uppercase;font-weight:700">Dispatch &amp; Accounting</div>
        <div><strong>Ledger A/c:</strong> ${salesLedgerName}</div>
        <div><strong>Dispatched Via:</strong> ${dispatchedThrough || "-"}</div>
        <div><strong>Destination:</strong> ${destination || "-"}</div>
        <div><strong>LR-RR / Doc:</strong> ${lrNo || dispatchDocNo || "-"}</div>
        <div><strong>Vehicle No:</strong> ${ewbVehicleNo || "-"}</div>
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th style="width:28px">#</th>
          <th>Item / Service Description</th>
          <th>HSN/SAC</th>
          <th style="text-align:right">Qty</th>
          <th style="text-align:right">Rate</th>
          <th style="text-align:right">Taxable</th>
          <th style="text-align:center">GST %</th>
          <th style="text-align:right">Tax ₹</th>
          <th style="text-align:right">Total ₹</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>

    <div class="totals">
      <table>
        <tr><td>Goods Transaction Total</td><td style="text-align:right">₹${formatInr(computed.goodsTxTotal)}</td></tr>
        ${computed.freightVal > 0 ? `<tr><td>Freight / Packing</td><td style="text-align:right">₹${formatInr(computed.freightVal)}</td></tr>` : ""}
        ${isInterState ? `<tr><td>IGST</td><td style="text-align:right">₹${formatInr(computed.igstTotal)}</td></tr>` : `<tr><td>CGST + SGST</td><td style="text-align:right">₹${formatInr(computed.cgstTotal)} + ₹${formatInr(computed.sgstTotal)}</td></tr>`}
        ${computed.rcmGstTotal > 0 ? `<tr><td style="color:#be123c">Tax under RCM (Payable by Buyer)</td><td style="text-align:right;color:#be123c">₹${formatInr(computed.rcmGstTotal)}</td></tr>` : ""}
        ${computed.roundVal !== 0 ? `<tr><td>Round Off</td><td style="text-align:right">₹${formatInr(computed.roundVal)}</td></tr>` : ""}
        <tr class="grand"><td>Grand Invoice Total</td><td style="text-align:right">₹${formatInr(computed.grandTotal)}</td></tr>
      </table>
    </div>

    <div class="words"><strong>Amount Chargeable (in words):</strong> ${amountInIndianWords(computed.grandTotal)}</div>

    <div class="footer">
      <div><strong>Declaration:</strong> Certified that all particulars are true &amp; correct.</div>
      <div style="text-align:right">
        <div>For <strong>${currentEntity?.name ?? "Authorized Enterprise"}</strong></div>
        <div style="margin-top:26px;border-top:1px solid #9ca3af;padding-top:4px">Authorised Signatory</div>
      </div>
    </div>
  </div>
</body>
</html>`);
    win.document.close();
    win.focus();
  }

  return (
    <div className="rounded-lg border-2 border-[#2b5c8f] shadow-2xl overflow-hidden bg-[#f4f9e9] text-slate-900 text-xs">
      {/* Tally Prime Dark Blue Window Bar */}
      <div className="bg-[#2a5696] text-white px-3 py-1.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <span className="font-bold tracking-wide text-amber-300">TallyPrime</span>
          <select
            value={currentEntity?.id ?? ""}
            onChange={(e) => onSelectEntityId(e.target.value)}
            className="rounded bg-[#1e4074] border border-sky-400/40 px-2 py-0.5 text-[11px] text-white font-semibold"
          >
            {entities.map((ent) => (
              <option key={ent.id} value={ent.id}>
                K: {ent.name} ({ent.company_code}) — {ent.is_gst_registered ? "GST" : "Non-GST"}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isJournal && !isStockJournal && (
            <select
              value={invoiceFormat}
              onChange={(e) => setInvoiceFormat(e.target.value as InvoiceFormatId)}
              aria-label="Invoice Print Format"
              className="rounded bg-[#1e4074] border border-sky-400/40 px-2 py-0.5 text-[11px] text-white"
            >
              <option value="classic">Print Format 1: Classic GST A4</option>
              <option value="modern">Print Format 2: Corporate Blue</option>
              <option value="thermal">Print Format 3: 80mm Retail POS</option>
              <option value="minimal">Print Format 4: Minimalist B&amp;W</option>
            </select>
          )}
          <button
            type="button"
            onClick={handleDownloadPdf}
            className="rounded bg-white/15 hover:bg-white/25 px-2.5 py-0.5 text-[11px] font-semibold flex items-center gap-1"
          >
            <Printer className="h-3 w-3" /> P: Print / PDF
          </button>
        </div>
      </div>

      {/* Tally Sub-Title Bar */}
      <div className="bg-[#c8ddf2] border-b border-[#8fb3d9] px-3 py-1 flex items-center justify-between font-bold text-[#103057] text-[11px]">
        <span>
          {alteringVoucher
            ? `Accounting Voucher Alteration (${alteringVoucher.voucher_number})`
            : isStockJournal
              ? "Inventory Voucher Creation"
              : "Accounting Voucher Creation"}
        </span>
        <span className="uppercase">{currentEntity?.name ?? "COMPANY"}</span>
        <span className="font-normal text-[10px]">
          {isGstActive ? `GSTIN: ${currentEntity?.gstin || "Active"}` : "Non-GST Branch"}
        </span>
      </div>

      {/* Main Split: Tally Voucher Body (Left) + Tally F-Key Right Bar */}
      <div className="flex flex-col lg:flex-row">
        {/* LEFT VOUCHER BODY (#f4f9e9 Tally Pastel Cream) */}
        <div className="flex-1 p-3.5 space-y-3 bg-[#f4f9e9]">
          {/* Row 1: Blue Voucher Badge + No. + Series + Date */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#cfd9b8] pb-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="bg-[#2b5c8f] text-white font-bold px-3 py-1 rounded-sm min-w-[92px] text-center">
                {isStockJournal ? "Stock Journal" : isJournal ? "Journal" : isSales ? "Sales" : "Purchase"}
              </span>
              <span className="font-semibold text-slate-700">No.</span>
              <span className="bg-[#fef3c7] border border-amber-400 px-2.5 py-0.5 font-mono font-bold text-slate-900">
                {savedInvoice?.voucher_number ?? (isStockJournal ? "SJ-AUTO" : isJournal ? "JRN-AUTO" : `${activeSeries.prefix}-AUTO`)}
              </span>
              {!isJournal && !isStockJournal && (
                <>
                  <select
                    value={activeSeries.id}
                    onChange={(e) => setSelectedSeriesId(e.target.value)}
                    className="rounded border border-slate-400 bg-white px-2 py-0.5 text-xs font-medium text-slate-900"
                  >
                    {seriesOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} ({s.prefix})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSeriesId(null);
                      setNewSeriesName("");
                      setShowNewSeriesModal(true);
                    }}
                    className="text-[11px] font-semibold text-[#2b5c8f] hover:underline"
                  >
                    +New
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSeriesId(activeSeries.id);
                      setNewSeriesName(activeSeries.name);
                      setNewSeriesPrefix(activeSeries.prefix);
                      setNewSeriesDocType(activeSeries.docType);
                      setShowNewSeriesModal(true);
                    }}
                    className="text-[11px] font-semibold text-slate-600 hover:underline"
                  >
                    Alter
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold text-slate-700">Date:</span>
              <input
                type="date"
                value={postingDate}
                onChange={(e) => setPostingDate(e.target.value)}
                className="border border-slate-400 bg-white px-2 py-0.5 font-mono text-xs text-slate-900"
              />
            </div>
          </div>

          {/* Row 2: Reference No. + Ref Date (exact Tally line) */}
          <div className="flex flex-wrap items-center gap-4 text-[11px]">
            <label className="flex items-center gap-2">
              <span className="w-24 text-slate-700 font-medium">Reference No :</span>
              <input
                value={referenceNo}
                onChange={(e) => setReferenceNo(e.target.value)}
                placeholder="Optional Ref No."
                className="w-36 border border-slate-300 bg-white px-2 py-0.5 text-xs"
              />
            </label>
            <label className="flex items-center gap-2">
              <span className="text-slate-700 font-medium">Date :</span>
              <input
                type="date"
                value={referenceDate}
                onChange={(e) => setReferenceDate(e.target.value)}
                className="border border-slate-300 bg-white px-2 py-0.5 text-xs font-mono"
              />
            </label>
            {alteringVoucher && (
              <div className="ml-auto flex items-center gap-2 bg-amber-100 border border-amber-400 px-2 py-0.5 rounded text-amber-950 font-semibold">
                Altering: {alteringVoucher.voucher_number}
                <button type="button" onClick={() => onCancelAlter?.()} className="underline ml-1">
                  Cancel
                </button>
              </div>
            )}
          </div>

          {/* ===================== JOURNAL (F7) EXACT TALLY DR/CR LAYOUT ===================== */}
          {isJournal ? (
            <div className="space-y-2 border-t border-b border-[#b9c6a0] py-2">
              <div className="grid grid-cols-12 bg-[#e8efda] border-b border-[#b9c6a0] px-2 py-1 font-bold text-slate-800">
                <div className="col-span-1">Dr/Cr</div>
                <div className="col-span-6">Particulars (Ledger A/c)</div>
                <div className="col-span-2 text-right">Debit ₹</div>
                <div className="col-span-2 text-right">Credit ₹</div>
                <div className="col-span-1 text-center"></div>
              </div>
              {jvRows.map((jr) => {
                const bal = trialBalance.find((t) => t.accountId === jr.accountId)?.netBalance ?? 0;
                return (
                  <div key={jr.id} className="grid grid-cols-12 gap-2 items-center px-2 py-1 border-b border-[#e2ead0]">
                    <div className="col-span-1">
                      <select
                        value={jr.side}
                        onChange={(e) =>
                          setJvRows((prev) =>
                            prev.map((x) => (x.id === jr.id ? { ...x, side: e.target.value as "Dr" | "Cr" } : x))
                          )
                        }
                        className="w-full border border-slate-400 bg-white px-1 py-1 font-bold"
                      >
                        <option value="Dr">Dr</option>
                        <option value="Cr">Cr</option>
                      </select>
                    </div>
                    <div className="col-span-6 space-y-0.5">
                      <select
                        value={jr.accountId || accounts[0]?.id}
                        onChange={(e) =>
                          setJvRows((prev) =>
                            prev.map((x) => (x.id === jr.id ? { ...x, accountId: e.target.value } : x))
                          )
                        }
                        className="w-full border border-slate-400 bg-white px-2 py-1 font-semibold text-slate-900"
                      >
                        {accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} ({a.gl_code})
                          </option>
                        ))}
                      </select>
                      {f12ShowCurBalance && (
                        <div className="text-[10px] italic text-slate-600 pl-1">
                          Cur Bal: ₹{formatInr(Math.abs(bal))} {bal >= 0 ? "Dr" : "Cr"}
                        </div>
                      )}
                    </div>
                    <div className="col-span-2">
                      {jr.side === "Dr" ? (
                        <input
                          type="number"
                          step="0.01"
                          value={jr.amount}
                          onChange={(e) =>
                            setJvRows((prev) =>
                              prev.map((x) => (x.id === jr.id ? { ...x, amount: e.target.value } : x))
                            )
                          }
                          className="w-full border border-amber-400 bg-[#fef3c7] px-2 py-1 text-right font-mono font-bold"
                        />
                      ) : (
                        <div className="text-right text-slate-400 font-mono">—</div>
                      )}
                    </div>
                    <div className="col-span-2">
                      {jr.side === "Cr" ? (
                        <input
                          type="number"
                          step="0.01"
                          value={jr.amount}
                          onChange={(e) =>
                            setJvRows((prev) =>
                              prev.map((x) => (x.id === jr.id ? { ...x, amount: e.target.value } : x))
                            )
                          }
                          className="w-full border border-amber-400 bg-[#fef3c7] px-2 py-1 text-right font-mono font-bold"
                        />
                      ) : (
                        <div className="text-right text-slate-400 font-mono">—</div>
                      )}
                    </div>
                    <div className="col-span-1 text-center">
                      {jvRows.length > 2 && (
                        <button
                          type="button"
                          onClick={() => setJvRows((prev) => prev.filter((x) => x.id !== jr.id))}
                          className="text-rose-600 hover:text-rose-800"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              <div className="flex items-center justify-between pt-2 px-2">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setJvRows((prev) => [
                        ...prev,
                        { id: `jv_${Date.now()}`, side: "Dr", accountId: accounts[0]?.id ?? "", amount: "0", refNote: "" },
                      ])
                    }
                    className="rounded border border-[#2b5c8f] bg-white px-2.5 py-1 font-semibold text-[#2b5c8f] hover:bg-sky-50"
                  >
                    + Add Dr/Cr Row
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingAccountId(null);
                      setNewLedgerName("");
                      setNewLedgerGroup("EXPENSE");
                      setNewLedgerSubGroup("Indirect Expenses");
                      setShowNewLedgerModal("JV");
                    }}
                    className="rounded border border-slate-400 bg-white px-2.5 py-1 font-semibold text-slate-800 hover:bg-slate-50"
                  >
                    + Alt+C: Create Ledger
                  </button>
                </div>
                <div className="flex items-center gap-6 font-mono font-bold text-sm">
                  <span className="border-t-2 border-b-2 border-slate-700 px-3 py-0.5">
                    Dr: ₹{formatInr(jvTotals.dr)}
                  </span>
                  <span className="border-t-2 border-b-2 border-slate-700 px-3 py-0.5">
                    Cr: ₹{formatInr(jvTotals.cr)}
                  </span>
                </div>
              </div>
            </div>
          ) : isStockJournal ? (
            /* ===================== STOCK JOURNAL (TRANSFER OF MATERIALS) TWO-PANE LAYOUT ===================== */
            <div className="space-y-3 border-t border-b border-[#b9c6a0] py-2.5">
              <div className="text-center font-bold underline text-slate-800 text-xs">
                Transfer of Materials
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-2 border border-[#8fa078] bg-[#f8fbf0]">
                {/* Left Pane: Source (Consumption) */}
                <div className="border-b lg:border-b-0 lg:border-r border-[#8fa078]">
                  <div className="bg-[#e9f0da] border-b border-[#8fa078] py-1 px-2 text-center font-bold text-slate-900">
                    Source (Consumption)
                  </div>
                  <div className="grid grid-cols-12 bg-[#eef4e1] border-b border-[#b9c6a0] px-2 py-1 text-[11px] font-bold text-slate-800">
                    <div className="col-span-4">Name of Item</div>
                    <div className="col-span-2">Godown</div>
                    <div className="col-span-2 text-right">Qty</div>
                    <div className="col-span-2 text-right">Rate</div>
                    <div className="col-span-2 text-right">Amount</div>
                  </div>
                  <div className="divide-y divide-[#e2ead0]">
                    {sjSourceRows.map((sr) => {
                      const rowAmt = (Number(sr.qty) || 0) * (Number(sr.rate) || 0);
                      return (
                        <div key={sr.id} className="grid grid-cols-12 gap-1 items-center px-2 py-1">
                          <div className="col-span-4 space-y-0.5">
                            <input
                              value={sr.itemName}
                              onChange={(e) =>
                                setSjSourceRows((prev) =>
                                  prev.map((x) => (x.id === sr.id ? { ...x, itemName: e.target.value, itemId: "" } : x))
                                )
                              }
                              placeholder="Consumed item..."
                              className="w-full border border-amber-400 bg-[#fef3c7] px-1.5 py-0.5 text-[11px] font-semibold"
                            />
                            {inventoryItems.length > 0 && (
                              <select
                                value={sr.itemId}
                                onChange={(e) => {
                                  const it = inventoryItems.find((i) => i.id === e.target.value);
                                  if (it) {
                                    setSjSourceRows((prev) =>
                                      prev.map((x) =>
                                        x.id === sr.id
                                          ? {
                                              ...x,
                                              itemId: it.id,
                                              itemName: it.name,
                                              rate: String(it.avg_cost || 0),
                                              unit: it.unit || "pcs",
                                            }
                                          : x
                                      )
                                    );
                                  }
                                }}
                                className="w-full border border-slate-300 bg-white px-1 py-0.5 text-[10px]"
                              >
                                <option value="">Pick Stock Item...</option>
                                {inventoryItems.map((it) => (
                                  <option key={it.id} value={it.id}>
                                    {it.name} ({Number(it.qty_on_hand)} {it.unit})
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                          <input
                            value={sr.godown}
                            onChange={(e) =>
                              setSjSourceRows((prev) =>
                                prev.map((x) => (x.id === sr.id ? { ...x, godown: e.target.value } : x))
                              )
                            }
                            className="col-span-2 border border-slate-300 bg-white px-1 py-0.5 text-[11px]"
                          />
                          <input
                            type="number"
                            step="0.01"
                            value={sr.qty}
                            onChange={(e) =>
                              setSjSourceRows((prev) =>
                                prev.map((x) => (x.id === sr.id ? { ...x, qty: e.target.value } : x))
                              )
                            }
                            className="col-span-2 border border-slate-300 bg-white px-1 py-0.5 text-right font-mono text-[11px]"
                          />
                          <input
                            type="number"
                            step="0.01"
                            value={sr.rate}
                            onChange={(e) =>
                              setSjSourceRows((prev) =>
                                prev.map((x) => (x.id === sr.id ? { ...x, rate: e.target.value } : x))
                              )
                            }
                            className="col-span-2 border border-slate-300 bg-white px-1 py-0.5 text-right font-mono text-[11px]"
                          />
                          <div className="col-span-2 text-right font-mono text-[11px] font-semibold">
                            {formatInr(rowAmt)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="flex items-center justify-between px-2 py-1.5 bg-[#eef4e1] border-t border-[#b9c6a0] text-[11px]">
                    <button
                      type="button"
                      onClick={() =>
                        setSjSourceRows((prev) => [
                          ...prev,
                          { id: `sjs_${Date.now()}`, itemId: "", itemName: "", godown: "Main Location", qty: "1", rate: "0", unit: "pcs" },
                        ])
                      }
                      className="text-[#2b5c8f] font-semibold hover:underline"
                    >
                      + Add Source Item
                    </button>
                    <span className="font-mono font-bold">Total Out: ₹{formatInr(sjTotals.sourceTotal)}</span>
                  </div>
                </div>

                {/* Right Pane: Destination (Production) */}
                <div>
                  <div className="bg-[#e9f0da] border-b border-[#8fa078] py-1 px-2 text-center font-bold text-slate-900">
                    Destination (Production)
                  </div>
                  <div className="grid grid-cols-12 bg-[#eef4e1] border-b border-[#b9c6a0] px-2 py-1 text-[11px] font-bold text-slate-800">
                    <div className="col-span-4">Name of Item</div>
                    <div className="col-span-2">Godown</div>
                    <div className="col-span-2 text-right">Qty</div>
                    <div className="col-span-2 text-right">Rate</div>
                    <div className="col-span-2 text-right">Amount</div>
                  </div>
                  <div className="divide-y divide-[#e2ead0]">
                    {sjDestRows.map((dr) => {
                      const rowAmt = (Number(dr.qty) || 0) * (Number(dr.rate) || 0);
                      return (
                        <div key={dr.id} className="grid grid-cols-12 gap-1 items-center px-2 py-1">
                          <div className="col-span-4 space-y-0.5">
                            <input
                              value={dr.itemName}
                              onChange={(e) =>
                                setSjDestRows((prev) =>
                                  prev.map((x) => (x.id === dr.id ? { ...x, itemName: e.target.value, itemId: "" } : x))
                                )
                              }
                              placeholder="Produced item..."
                              className="w-full border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-semibold"
                            />
                            {inventoryItems.length > 0 && (
                              <select
                                value={dr.itemId}
                                onChange={(e) => {
                                  const it = inventoryItems.find((i) => i.id === e.target.value);
                                  if (it) {
                                    setSjDestRows((prev) =>
                                      prev.map((x) =>
                                        x.id === dr.id
                                          ? {
                                              ...x,
                                              itemId: it.id,
                                              itemName: it.name,
                                              rate: String(it.avg_cost || 0),
                                              unit: it.unit || "pcs",
                                            }
                                          : x
                                      )
                                    );
                                  }
                                }}
                                className="w-full border border-slate-300 bg-white px-1 py-0.5 text-[10px]"
                              >
                                <option value="">Pick Stock Item...</option>
                                {inventoryItems.map((it) => (
                                  <option key={it.id} value={it.id}>
                                    {it.name} ({Number(it.qty_on_hand)} {it.unit})
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                          <input
                            value={dr.godown}
                            onChange={(e) =>
                              setSjDestRows((prev) =>
                                prev.map((x) => (x.id === dr.id ? { ...x, godown: e.target.value } : x))
                              )
                            }
                            className="col-span-2 border border-slate-300 bg-white px-1 py-0.5 text-[11px]"
                          />
                          <input
                            type="number"
                            step="0.01"
                            value={dr.qty}
                            onChange={(e) =>
                              setSjDestRows((prev) =>
                                prev.map((x) => (x.id === dr.id ? { ...x, qty: e.target.value } : x))
                              )
                            }
                            className="col-span-2 border border-slate-300 bg-white px-1 py-0.5 text-right font-mono text-[11px]"
                          />
                          <input
                            type="number"
                            step="0.01"
                            value={dr.rate}
                            onChange={(e) =>
                              setSjDestRows((prev) =>
                                prev.map((x) => (x.id === dr.id ? { ...x, rate: e.target.value } : x))
                              )
                            }
                            className="col-span-2 border border-slate-300 bg-white px-1 py-0.5 text-right font-mono text-[11px]"
                          />
                          <div className="col-span-2 text-right font-mono text-[11px] font-semibold">
                            {formatInr(rowAmt)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div className="flex items-center justify-between px-2 py-1.5 bg-[#eef4e1] border-t border-[#b9c6a0] text-[11px]">
                    <button
                      type="button"
                      onClick={() =>
                        setSjDestRows((prev) => [
                          ...prev,
                          { id: `sjd_${Date.now()}`, itemId: "", itemName: "", godown: "Main Location", qty: "1", rate: "0", unit: "pcs" },
                        ])
                      }
                      className="text-[#2b5c8f] font-semibold hover:underline"
                    >
                      + Add Dest Item
                    </button>
                    <span className="font-mono font-bold">Total In: ₹{formatInr(sjTotals.destTotal)}</span>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            /* ===================== SALES (F8) & PURCHASE (F9) EXACT TALLY HEADER ===================== */
            <>
              <div className="space-y-2 border-b border-[#b9c6a0] pb-3">
                {/* Party A/c name */}
                <div className="relative grid grid-cols-12 items-start gap-2">
                  <div className="col-span-12 sm:col-span-3 font-semibold text-slate-800 pt-1">
                    Party A/c name :
                  </div>
                  <div className="col-span-12 sm:col-span-9 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        value={partyQuery}
                        onFocus={() => setPartyDropdownOpen(true)}
                        onChange={(e) => {
                          setPartyQuery(e.target.value);
                          setPartyName(e.target.value);
                          setSelectedPartyId("");
                          setPartyDropdownOpen(true);
                        }}
                        placeholder="Type party name, phone or GSTIN (pick or create)..."
                        className="flex-1 min-w-[210px] border border-amber-400 bg-[#fef3c7] px-2.5 py-1 font-semibold text-slate-900"
                      />
                      <button
                        type="button"
                        onClick={openCreatePartyModal}
                        className="rounded border border-[#2b5c8f] bg-white px-2 py-1 text-[11px] font-semibold text-[#2b5c8f] hover:bg-sky-50 flex items-center gap-1"
                      >
                        <UserPlus className="h-3 w-3" /> Alt+C: Create Party
                      </button>
                      {selectedPartyId && (
                        <button
                          type="button"
                          onClick={openEditSelectedPartyModal}
                          className="rounded border border-slate-400 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          Modify
                        </button>
                      )}
                      {f12ProvideBuyer && (
                        <button
                          type="button"
                          onClick={() => setShowPartyDetailsModal(true)}
                          className="text-[11px] font-semibold text-[#2b5c8f] hover:underline"
                        >
                          Party Details
                        </button>
                      )}
                      {f12ProvideDispatch && (
                        <button
                          type="button"
                          onClick={() => setShowDispatchModal(true)}
                          className="text-[11px] font-semibold text-amber-800 hover:underline"
                        >
                          Dispatch Details
                        </button>
                      )}
                    </div>

                    {partyDropdownOpen && (
                      <div className="absolute right-0 top-full z-30 mt-0.5 w-80 border border-[#2b5c8f] bg-[#eef5fc] shadow-2xl text-xs">
                        <div className="bg-[#2b5c8f] text-white px-2.5 py-1 font-bold flex items-center justify-between">
                          <span>List of Ledger Accounts</span>
                          <button
                            type="button"
                            onClick={() => setPartyDropdownOpen(false)}
                            className="text-[10px] underline"
                          >
                            Esc
                          </button>
                        </div>
                        <div className="flex justify-end gap-3 px-2.5 py-1 border-b border-[#c5daef] bg-[#e2effb] text-[11px] font-semibold text-[#103057]">
                          <button
                            type="button"
                            onClick={() => {
                              setPartyDropdownOpen(false);
                              openCreatePartyModal();
                            }}
                            className="hover:underline"
                          >
                            Create {partyQuery ? `("${partyQuery}")` : ""}
                          </button>
                          <span>({filteredParties.length} ▲)</span>
                        </div>
                        <div className="max-h-56 overflow-y-auto">
                          {filteredParties.map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => selectExistingParty(p)}
                              className="w-full text-left px-3 py-1 hover:bg-[#fbbf24] hover:text-slate-950 border-b border-[#dbe8f5]"
                            >
                              <div className="font-semibold text-slate-900">{p.name}</div>
                              <div className="text-[10px] text-slate-600">
                                {p.gstin || "Unregistered"} {p.phone ? `• ${p.phone}` : ""}
                              </div>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-600">
                      {f12ShowCurBalance && (
                        <span className="italic">
                          Current balance : <strong className="font-mono text-slate-800">₹{formatInr(Math.abs(partyGlBalance))} {partyGlBalance >= 0 ? "Dr" : "Cr"}</strong>
                        </span>
                      )}
                      <span>
                        GSTIN: <strong className="font-mono text-slate-900">{partyGstin || "Unregistered"}</strong>
                      </span>
                      <span>
                        POS: <strong className="text-slate-900">{placeOfSupplyLabel}</strong> ({isInterState ? "IGST" : "CGST+SGST"})
                      </span>
                      <select
                        value={resolvedPartyGlId}
                        onChange={(e) => setPartyGlId(e.target.value)}
                        className="border border-slate-300 bg-white px-1.5 py-0.5 text-[11px]"
                      >
                        {partyGroupAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            A/c: {a.name} ({a.gl_code})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                {/* Sales ledger / Purchase ledger */}
                <div className="grid grid-cols-12 items-start gap-2">
                  <div className="col-span-12 sm:col-span-3 font-semibold text-slate-800 pt-1">
                    {isSales ? "Sales ledger :" : "Purchase ledger :"}
                  </div>
                  <div className="col-span-12 sm:col-span-9 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={resolvedMainLedgerId}
                        onChange={(e) => setMainLedgerId(e.target.value)}
                        className="flex-1 min-w-[210px] border border-slate-400 bg-white px-2.5 py-1 font-semibold text-slate-900"
                      >
                        {primaryGroupAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} ({a.gl_code})
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAccountId(null);
                          setNewLedgerName("");
                          setNewLedgerCode("");
                          setNewLedgerOpening("0");
                          setNewLedgerGroup(isSales ? "REVENUE" : "EXPENSE");
                          setNewLedgerSubGroup(isSales ? "Sales Accounts" : "Purchase Accounts");
                          setShowNewLedgerModal("MAIN");
                        }}
                        className="rounded border border-[#2b5c8f] bg-white px-2 py-1 text-[11px] font-semibold text-[#2b5c8f] hover:bg-sky-50"
                      >
                        + Create Ledger
                      </button>
                      {resolvedMainLedgerId && (
                        <button
                          type="button"
                          onClick={() => openEditLedgerModal("MAIN", resolvedMainLedgerId)}
                          className="rounded border border-slate-400 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          Modify
                        </button>
                      )}
                    </div>
                    {f12ShowCurBalance && (
                      <div className="text-[11px] italic text-slate-600">
                        Current balance : <strong className="font-mono text-slate-800">₹{formatInr(Math.abs(mainLedgerBalance))} {mainLedgerBalance >= 0 ? "Dr" : "Cr"}</strong>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Clean Spacious Tally 7-Column Item Table (Matches Screenshot 49a243d4 / 10646332!) */}
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-t border-b border-[#8fa078] bg-[#e9f0da] text-slate-900">
                      <th className="py-1.5 px-2 text-left font-bold">Name of Item</th>
                      <th className="py-1.5 px-2 text-center font-bold w-24">HSN/SAC</th>
                      <th className="py-1.5 px-2 text-center font-bold w-20">GST %</th>
                      <th className="py-1.5 px-2 text-right font-bold w-20">Quantity</th>
                      <th className="py-1.5 px-2 text-right font-bold w-24">
                        {f12RateInclusiveTax ? "Incl. Rate" : "Rate"}
                      </th>
                      <th className="py-1.5 px-2 text-center font-bold w-16">per</th>
                      <th className="py-1.5 px-2 text-right font-bold w-28">Amount ₹</th>
                      <th className="py-1.5 px-1 w-8"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {computed.rowDetails.map((r) => (
                      <tr key={r.id} className="border-b border-[#e2ead0] hover:bg-[#edf4dc]">
                        <td className="py-1.5 px-2 space-y-1 relative">
                          <div className="flex items-center gap-1">
                            <input
                              value={r.description}
                              onFocus={() => setActiveItemPickerRowId(r.id)}
                              onChange={(e) => {
                                updateRow(r.id, { description: e.target.value });
                                setActiveItemPickerRowId(r.id);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") setActiveItemPickerRowId(null);
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  setActiveItemPickerRowId(null);
                                  openItemGstVerifyPopup(r.id);
                                }
                              }}
                              placeholder="Enter Stock Item or Service name..."
                              className="w-full border border-slate-300 bg-white px-2 py-1 font-semibold text-slate-900"
                            />
                            <button
                              type="button"
                              title="AI Suggest HSN & GST"
                              onClick={() => suggestHsnForRow(r)}
                              className="border border-emerald-600/40 bg-emerald-50 px-1.5 py-1 text-emerald-800 hover:bg-emerald-100"
                            >
                              <Wand2 className="h-3.5 w-3.5" />
                            </button>
                          </div>

                          {activeItemPickerRowId === r.id && (
                            <div className="absolute left-2 top-9 z-40 w-[500px] max-w-[90vw] border border-[#2b5c8f] bg-[#eef5fc] shadow-2xl text-[11px]">
                              <div className="bg-[#2b5c8f] text-white px-2.5 py-1 font-bold flex items-center justify-between">
                                <span>List of Stock Items</span>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setNewItemSku("");
                                      setNewItemName(r.description);
                                      setNewItemHsn(r.hsnCode || "8471");
                                      setNewItemGstRate(r.gstRate || "18");
                                      setNewItemUnit(r.unit || "pcs");
                                      setNewItemRate(r.rate || "0");
                                      setNewItemOpeningQty("0");
                                      setShowNewStockItemModal(true);
                                    }}
                                    className="bg-amber-400 text-slate-950 px-1.5 py-0.5 rounded-sm font-bold"
                                  >
                                    + Alt+C: Create Item
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setActiveItemPickerRowId(null)}
                                    className="underline"
                                  >
                                    Close
                                  </button>
                                </div>
                              </div>
                              <div className="grid grid-cols-12 px-2.5 py-1 border-b border-[#b8d1eb] bg-[#e2effb] font-bold text-[#103057]">
                                <span className="col-span-5">ItemName</span>
                                <span className="col-span-2 text-right">GSTRate</span>
                                <span className="col-span-2 text-center">HSN/SAC</span>
                                <span className="col-span-3 text-right">CL Qty / Cost</span>
                              </div>
                              <div className="max-h-48 overflow-y-auto">
                                {inventoryItems
                                  .filter(
                                    (it) =>
                                      !r.description.trim() ||
                                      it.name.toLowerCase().includes(r.description.trim().toLowerCase()) ||
                                      it.sku.toLowerCase().includes(r.description.trim().toLowerCase())
                                  )
                                  .map((it) => (
                                    <button
                                      key={it.id}
                                      type="button"
                                      onClick={() => {
                                        updateRow(r.id, {
                                          description: it.name,
                                          hsnCode: it.hsn_code || "8471",
                                          hsnDescription: it.description || it.name,
                                          unit: it.unit || "pcs",
                                          rate: String(it.avg_cost || 0),
                                          gstRate: String(it.gst_rate || 18),
                                          rateSource: "As per Masters/Company",
                                        });
                                        setActiveItemPickerRowId(null);
                                        if (f12PopupGstOnItem) {
                                          openItemGstVerifyPopup(r.id);
                                        }
                                      }}
                                      className="w-full grid grid-cols-12 px-2.5 py-1 text-left border-b border-[#dbe8f5] hover:bg-[#fbbf24] text-[#103057]"
                                    >
                                      <span className="col-span-5 font-semibold truncate">{it.name}</span>
                                      <span className="col-span-2 text-right font-mono">{Number(it.gst_rate)}%</span>
                                      <span className="col-span-2 text-center font-mono">{it.hsn_code}</span>
                                      <span className="col-span-3 text-right font-mono italic">
                                        {Number(it.qty_on_hand)} {it.unit} @ ₹{Number(it.avg_cost)}
                                      </span>
                                    </button>
                                  ))}
                                {inventoryItems.length === 0 && (
                                  <div className="px-3 py-2 text-slate-500 italic">
                                    No stock items yet — click &quot;+ Alt+C: Create Item&quot; to add one.
                                  </div>
                                )}
                              </div>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-2 text-[10px]">
                            <button
                              type="button"
                              onClick={() => setActiveItemPickerRowId(activeItemPickerRowId === r.id ? null : r.id)}
                              className="text-[#2b5c8f] font-semibold hover:underline"
                            >
                              List of Stock Items
                            </button>
                            <span>•</span>
                            <button
                              type="button"
                              onClick={() => openItemGstVerifyPopup(r.id)}
                              className="text-[#2b5c8f] font-semibold hover:underline"
                            >
                              Item Alloc / Verify GST {r.useCustomTaxable ? "(Sec 15 Custom)" : ""} {r.isRcm ? "(RCM)" : ""}
                            </button>
                          </div>
                        </td>
                        <td className="py-1.5 px-2 text-center align-top">
                          <input
                            value={r.hsnCode}
                            onChange={(e) => updateRow(r.id, { hsnCode: e.target.value })}
                            className="w-full border border-slate-300 bg-white px-1.5 py-1 text-center font-mono text-rose-700 font-semibold"
                          />
                        </td>
                        <td className="py-1.5 px-2 text-center align-top">
                          <select
                            value={computed.isBillOfSupply ? "0" : r.gstRate}
                            disabled={computed.isBillOfSupply}
                            onChange={(e) => updateRow(r.id, { gstRate: e.target.value })}
                            className="w-full border border-slate-300 bg-white px-1 py-1 font-mono text-rose-700 font-semibold"
                          >
                            <option value="0">0%</option>
                            <option value="3">3%</option>
                            <option value="5">5%</option>
                            <option value="12">12%</option>
                            <option value="18">18%</option>
                            <option value="28">28%</option>
                          </select>
                        </td>
                        <td className="py-1.5 px-2 align-top">
                          <input
                            type="number"
                            step="0.01"
                            value={r.qty}
                            onChange={(e) => updateRow(r.id, { qty: e.target.value })}
                            className="w-full border border-slate-300 bg-white px-1.5 py-1 text-right font-mono font-semibold"
                          />
                        </td>
                        <td className="py-1.5 px-2 align-top">
                          <input
                            type="number"
                            step="0.01"
                            value={r.rate}
                            onChange={(e) => updateRow(r.id, { rate: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && f12PopupGstOnItem) {
                                e.preventDefault();
                                openItemGstVerifyPopup(r.id);
                              }
                            }}
                            className="w-full border border-slate-300 bg-white px-1.5 py-1 text-right font-mono font-semibold"
                          />
                        </td>
                        <td className="py-1.5 px-2 align-top">
                          <select
                            value={r.unit}
                            onChange={(e) => updateRow(r.id, { unit: e.target.value })}
                            className="w-full border border-slate-300 bg-white px-1 py-1 text-center"
                          >
                            <option value="pcs">pcs</option>
                            <option value="NOS">NOS</option>
                            <option value="KGS">KGS</option>
                            <option value="BOX">BOX</option>
                            <option value="MTR">MTR</option>
                          </select>
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono font-bold text-slate-900 align-top pt-2.5">
                          {formatInr(r.txValue)}
                        </td>
                        <td className="py-1.5 px-1 text-center align-top pt-2">
                          {rows.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setRows((prev) => prev.filter((x) => x.id !== r.id))}
                              className="text-rose-600 hover:text-rose-800"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="py-1.5 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setRows((prev) => [...prev, makeEmptyRow()])}
                    className="rounded border border-[#2b5c8f] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#2b5c8f] hover:bg-sky-50"
                  >
                    + Add Item Row
                  </button>
                  <span className="text-[11px] text-slate-500">
                    Tip: Click &quot;Item Alloc / Verify GST&quot; or press Enter on Rate for Tally GST Details &amp; Sec 15 Override
                  </span>
                </div>
              </div>

              {/* Additional Tally Ledger Lines inside the sheet (Freight + Output CGST/SGST/IGST + Round Off) */}
              <div className="border-t border-[#b9c6a0] pt-2 space-y-1.5">
                <div className="grid grid-cols-12 items-center gap-2">
                  <div className="col-span-6 flex items-center gap-2">
                    <select
                      value={freightLedgerId || resolvedMainLedgerId}
                      onChange={(e) => setFreightLedgerId(e.target.value)}
                      className="border border-slate-300 bg-white px-2 py-0.5 font-semibold text-slate-800"
                    >
                      {chargeLedgers.map((a) => (
                        <option key={a.id} value={a.id}>
                          Freight / Charges: {a.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAccountId(null);
                        setNewLedgerName("");
                        setNewLedgerGroup("REVENUE");
                        setNewLedgerSubGroup("Freight & Forwarding");
                        setShowNewLedgerModal("FREIGHT");
                      }}
                      className="text-[10px] font-semibold text-[#2b5c8f] hover:underline"
                    >
                      +Ledger
                    </button>
                  </div>
                  <div className="col-span-3 text-right">
                    <select
                      value={freightGstRate}
                      onChange={(e) => setFreightGstRate(e.target.value)}
                      className="border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[11px]"
                    >
                      <option value="0">0% GST</option>
                      <option value="5">5% GST</option>
                      <option value="12">12% GST</option>
                      <option value="18">18% GST</option>
                    </select>
                  </div>
                  <div className="col-span-3">
                    <input
                      type="number"
                      step="0.01"
                      value={freightAmount}
                      onChange={(e) => setFreightAmount(e.target.value)}
                      placeholder="0.00"
                      className="w-full border border-slate-300 bg-white px-2 py-0.5 text-right font-mono font-semibold"
                    />
                  </div>
                </div>

                {isInterState ? (
                  <div className="grid grid-cols-12 items-center gap-2">
                    <div className="col-span-9 flex items-center gap-2 font-semibold text-slate-800">
                      <span>{isSales ? "OUTPUT IGST" : "INPUT IGST"}</span>
                      <select
                        value={resolvedGstLedgerId}
                        onChange={(e) => setGstTaxLedgerId(e.target.value)}
                        className="border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-normal"
                      >
                        {taxLedgers.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAccountId(null);
                          setNewLedgerName("");
                          setNewLedgerGroup(isSales ? "LIABILITY" : "ASSET");
                          setNewLedgerSubGroup("Duties & Taxes");
                          setShowNewLedgerModal("GST");
                        }}
                        className="text-[10px] text-[#2b5c8f] hover:underline font-normal"
                      >
                        +GST Ledger
                      </button>
                    </div>
                    <div className="col-span-3 text-right font-mono font-bold text-slate-900">
                      {formatInr(computed.igstTotal)}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-12 items-center gap-2">
                      <div className="col-span-9 flex items-center gap-2 font-semibold text-slate-800">
                        <span>{isSales ? "OUTPUT CGST" : "INPUT CGST"}</span>
                        <select
                          value={resolvedGstLedgerId}
                          onChange={(e) => setGstTaxLedgerId(e.target.value)}
                          className="border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] font-normal"
                        >
                          {taxLedgers.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingAccountId(null);
                            setNewLedgerName("");
                            setNewLedgerGroup(isSales ? "LIABILITY" : "ASSET");
                            setNewLedgerSubGroup("Duties & Taxes");
                            setShowNewLedgerModal("GST");
                          }}
                          className="text-[10px] text-[#2b5c8f] hover:underline font-normal"
                        >
                          +GST Ledger
                        </button>
                      </div>
                      <div className="col-span-3 text-right font-mono font-bold text-slate-900">
                        {formatInr(computed.cgstTotal)}
                      </div>
                    </div>
                    <div className="grid grid-cols-12 items-center gap-2">
                      <div className="col-span-9 font-semibold text-slate-800">
                        {isSales ? "OUTPUT SGST" : "INPUT SGST"}
                      </div>
                      <div className="col-span-3 text-right font-mono font-bold text-slate-900">
                        {formatInr(computed.sgstTotal)}
                      </div>
                    </div>
                  </>
                )}

                {computed.rcmGstTotal > 0 && (
                  <div className="grid grid-cols-12 items-center gap-2 text-rose-700 font-semibold">
                    <div className="col-span-9">RCM Tax Liability (Payable by Recipient u/s 9(3))</div>
                    <div className="col-span-3 text-right font-mono">{formatInr(computed.rcmGstTotal)}</div>
                  </div>
                )}

                <div className="grid grid-cols-12 items-center gap-2">
                  <div className="col-span-9 font-semibold text-slate-800">ROUND OFF (+/-)</div>
                  <div className="col-span-3">
                    <input
                      type="number"
                      step="0.01"
                      value={roundOff}
                      onChange={(e) => setRoundOff(e.target.value)}
                      className="w-full border border-slate-300 bg-white px-2 py-0.5 text-right font-mono"
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {/* E-Way Bill Quick Bar (when toggled) */}
          {showEwbPanel && isGstActive && !isJournal && (
            <div className="rounded border border-amber-500 bg-amber-50 p-2.5 flex flex-wrap items-end gap-2">
              <div>
                <label className="block text-[10px] font-semibold text-slate-700">Vehicle No</label>
                <input
                  value={ewbVehicleNo}
                  onChange={(e) => setEwbVehicleNo(e.target.value)}
                  className="border border-slate-400 bg-white px-2 py-1 font-mono uppercase w-32"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-700">Distance KM</label>
                <input
                  type="number"
                  value={ewbDistanceKm}
                  onChange={(e) => setEwbDistanceKm(e.target.value)}
                  className="border border-slate-400 bg-white px-2 py-1 font-mono w-20"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-700">Mode</label>
                <select
                  value={ewbTransMode}
                  onChange={(e) => setEwbTransMode(e.target.value as typeof ewbTransMode)}
                  className="border border-slate-400 bg-white px-2 py-1"
                >
                  <option value="1">1-Road</option>
                  <option value="2">2-Rail</option>
                  <option value="3">3-Air</option>
                  <option value="4">4-Ship</option>
                </select>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={handleGenerateEwayBill}
                className="rounded bg-[#2b5c8f] px-3 py-1.5 font-bold text-white hover:bg-[#204872]"
              >
                Generate e-Way Bill (GSP)
              </button>
              {ewbResult && <span className="font-mono font-bold text-emerald-800">{ewbResult}</span>}
            </div>
          )}

          {/* Linked Docs Drawer */}
          {showLinkedDocs && (
            <div className="rounded border border-sky-400 bg-sky-50 p-2.5 grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="flex items-center gap-1.5 font-semibold text-[#103057] sm:col-span-3">
                <Cloud className="h-3.5 w-3.5" /> Linked Docs (Google Drive / BYOS Attachment)
              </div>
              <input type="file" multiple onChange={(e) => setUploadFiles(e.target.files)} className="text-[11px]" />
              <input
                value={shareDocName}
                onChange={(e) => setShareDocName(e.target.value)}
                placeholder="Doc Name (Bill.pdf)"
                className="border border-slate-300 bg-white px-2 py-1"
              />
              <input
                value={shareDocUrl}
                onChange={(e) => setShareDocUrl(e.target.value)}
                placeholder="Drive Share URL"
                className="border border-slate-300 bg-white px-2 py-1"
              />
            </div>
          )}

          {/* Tally Bottom Footer: Provide e-Way Bill | Narration | Qty & Total + Accept */}
          <div className="border-t-2 border-[#8fa078] pt-2.5 space-y-2">
            {!isJournal && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => setShowEwbPanel((v) => !v)}
                  className="text-slate-800 font-semibold hover:underline"
                >
                  Provide GST / e-Way Bill details :{" "}
                  <span className="font-bold text-[#2b5c8f]">{showEwbPanel ? "Yes" : "No"}</span>
                </button>
                <div className="flex items-center gap-6 font-mono font-bold text-sm">
                  <span>{computed.totalQty} {rows[0]?.unit || "pcs"}</span>
                  <span className="border-t border-b-2 border-slate-900 px-3 py-0.5 text-base">
                    ₹{formatInr(computed.grandTotal)}
                  </span>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-700 w-20">Narration :</span>
              <input
                value={narration}
                onChange={(e) => setNarration(e.target.value)}
                placeholder="Enter voucher narration..."
                className="flex-1 border border-slate-300 bg-white px-2.5 py-1 text-xs"
              />
              <button
                type="button"
                onClick={() => setShowLinkedDocs((v) => !v)}
                className="border border-slate-400 bg-white px-2.5 py-1 text-[11px] font-semibold hover:bg-slate-100"
              >
                Linked Doc.
              </button>
            </div>

            {!isJournal && (
              <div className="text-[11px] text-slate-600">
                <strong>In Words:</strong> {amountInIndianWords(computed.grandTotal)}
              </div>
            )}

            {savedInvoice && (
              <div className="rounded border border-emerald-600 bg-emerald-50 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-emerald-950">
                <span className="font-bold flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                  Saved: {savedInvoice.voucher_number}
                  {savedInvoice.eway_bill_no ? ` • EWB: ${savedInvoice.eway_bill_no}` : ""}
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadPdf}
                    className="rounded bg-[#2b5c8f] px-3 py-1 font-bold text-white hover:bg-[#1e4074] flex items-center gap-1"
                  >
                    <FileDown className="h-3.5 w-3.5" /> Download PDF
                  </button>
                  {isGstActive && !isJournal && (
                    <button
                      type="button"
                      onClick={() => setShowEwbPanel(true)}
                      className="rounded bg-amber-500 px-3 py-1 font-bold text-slate-950 hover:bg-amber-400 flex items-center gap-1"
                    >
                      <Truck className="h-3.5 w-3.5" /> Make E-Way Bill
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={handlePostInvoice}
                className="rounded bg-[#2b5c8f] px-5 py-2 font-bold text-white hover:bg-[#1e4074] disabled:opacity-50"
              >
                {busy
                  ? "Saving..."
                  : alteringVoucher
                    ? `A: Accept & Update (${alteringVoucher.voucher_number})`
                    : "A: Accept & Save Voucher"}
              </button>
              {!isJournal && !isStockJournal && (
                <>
                  <button
                    type="button"
                    onClick={handleDownloadPdf}
                    className="rounded border border-slate-400 bg-white px-3.5 py-2 font-semibold text-slate-800 hover:bg-slate-100 flex items-center gap-1"
                  >
                    <FileDown className="h-3.5 w-3.5" /> Download PDF
                  </button>
                  {isGstActive && (
                    <button
                      type="button"
                      onClick={() => setShowEwbPanel((v) => !v)}
                      className="rounded border border-amber-500 bg-amber-100 px-3.5 py-2 font-semibold text-amber-950 hover:bg-amber-200 flex items-center gap-1"
                    >
                      <Truck className="h-3.5 w-3.5" /> Make E-Way Bill
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {/* RIGHT TALLY BUTTON BAR (#e3ecf7 Light Ice Blue) */}
        <div className="w-full lg:w-44 bg-[#e3ecf7] border-t lg:border-t-0 lg:border-l border-[#9db8d8] p-2 flex lg:flex-col flex-wrap gap-1 text-[11px] text-[#103057]">
          {(
            [
              ["BANK", "F4/F5: Bank / Pay"],
              ["JOURNAL", "F7: Journal"],
              ["SALES", "F8: Sales"],
              ["PURCHASE", "F9: Purchase"],
              ["MANUFACTURING", "F10: Stock Journal"],
              ["EXPENSE", "Expense"],
              ...(entities.length > 1 ? [["INTER_BRANCH", "Inter-Branch"]] : []),
              ...(features.payroll ? [["PAYROLL", "Payroll"]] : []),
            ] as Array<[Parameters<typeof onSwitchVoucherType>[0], string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onSwitchVoucherType(id)}
              className={`text-left px-2.5 py-1.5 rounded-sm border font-medium transition ${
                voucherType === id
                  ? "bg-[#2b5c8f] text-white border-[#1d4269] font-bold"
                  : "bg-white/90 border-[#b8cce4] hover:bg-[#fef3c7]"
              }`}
            >
              {label}
            </button>
          ))}

          <div className="hidden lg:block border-t border-[#b8cce4] my-1" />

          {!isJournal && !isStockJournal && (
            <>
              <button
                type="button"
                onClick={() => setShowPartyDetailsModal(true)}
                className="text-left px-2.5 py-1.5 rounded-sm border border-[#b8cce4] bg-white/90 hover:bg-[#fef3c7]"
              >
                I: Party / Bill-Ship
              </button>
              <button
                type="button"
                onClick={() => setShowDispatchModal(true)}
                className="text-left px-2.5 py-1.5 rounded-sm border border-[#b8cce4] bg-white/90 hover:bg-[#fef3c7]"
              >
                Dispatch Details
              </button>
              <button
                type="button"
                onClick={() => openItemGstVerifyPopup(rows[0]?.id ?? "row_1")}
                className="text-left px-2.5 py-1.5 rounded-sm border border-[#b8cce4] bg-white/90 hover:bg-[#fef3c7]"
              >
                GST / Item Verify
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setShowF12Modal(true)}
            className="text-left px-2.5 py-1.5 rounded-sm border border-[#2b5c8f] bg-amber-100 hover:bg-amber-200 font-bold text-[#103057] mt-auto"
          >
            F12: Configure
          </button>
        </div>
      </div>

      {/* ===================== TALLY WHITE POPUPS (CLEAN & READABLE) ===================== */}

      {/* Modal: Tally Party Details (Buyer Bill To & Consignee Ship To) */}
      {showPartyDetailsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-3xl border-2 border-[#2b5c8f] bg-white text-slate-900 shadow-2xl text-xs">
            <div className="bg-[#2b5c8f] text-white px-4 py-2 font-bold flex items-center justify-between">
              <span>Party Details — Buyer (Bill To) &amp; Consignee (Ship To)</span>
              <label className="inline-flex items-center gap-1.5 font-normal cursor-pointer">
                <input
                  type="checkbox"
                  checked={sameAsBuyer}
                  onChange={(e) => setSameAsBuyer(e.target.checked)}
                />
                Consignee same as Buyer
              </label>
            </div>

            <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2 border-r border-slate-200 pr-2">
                <div className="font-bold text-[#2b5c8f] border-b pb-1">Buyer (Bill to)</div>
                <input
                  value={partyName}
                  onChange={(e) => setPartyName(e.target.value)}
                  placeholder="Buyer Name"
                  className="w-full border border-slate-300 px-2.5 py-1.5"
                />
                <textarea
                  rows={2}
                  value={buyerAddress}
                  onChange={(e) => setBuyerAddress(e.target.value)}
                  placeholder="Billing Address..."
                  className="w-full border border-slate-300 px-2.5 py-1.5"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={buyerState}
                    onChange={(e) => setBuyerState(e.target.value)}
                    placeholder="State (e.g. Delhi)"
                    className="border border-slate-300 px-2.5 py-1.5"
                  />
                  <input
                    value={buyerPincode}
                    onChange={(e) => setBuyerPincode(e.target.value)}
                    placeholder="Pincode"
                    className="border border-slate-300 px-2.5 py-1.5 font-mono"
                  />
                  <select
                    value={buyerRegType}
                    onChange={(e) => setBuyerRegType(e.target.value as typeof buyerRegType)}
                    className="border border-slate-300 px-2 py-1.5"
                  >
                    <option value="Regular">Regular</option>
                    <option value="Composition">Composition</option>
                    <option value="Unregistered">Unregistered</option>
                    <option value="Consumer">Consumer</option>
                  </select>
                  <input
                    value={partyGstin}
                    onChange={(e) => setPartyGstin(e.target.value.toUpperCase())}
                    placeholder="GSTIN/UIN"
                    className="border border-slate-300 px-2.5 py-1.5 font-mono uppercase"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="font-bold text-[#2b5c8f] border-b pb-1">Consignee (Ship to)</div>
                <input
                  disabled={sameAsBuyer}
                  value={sameAsBuyer ? partyName : consigneeName}
                  onChange={(e) => setConsigneeName(e.target.value)}
                  placeholder="Consignee Name"
                  className="w-full border border-slate-300 px-2.5 py-1.5 disabled:bg-slate-100"
                />
                <textarea
                  rows={2}
                  disabled={sameAsBuyer}
                  value={sameAsBuyer ? buyerAddress : consigneeAddress}
                  onChange={(e) => setConsigneeAddress(e.target.value)}
                  placeholder="Shipping Address..."
                  className="w-full border border-slate-300 px-2.5 py-1.5 disabled:bg-slate-100"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    disabled={sameAsBuyer}
                    value={sameAsBuyer ? buyerState : consigneeState}
                    onChange={(e) => setConsigneeState(e.target.value)}
                    placeholder="Ship State"
                    className="border border-slate-300 px-2.5 py-1.5 disabled:bg-slate-100"
                  />
                  <input
                    disabled={sameAsBuyer}
                    value={sameAsBuyer ? buyerPincode : consigneePincode}
                    onChange={(e) => setConsigneePincode(e.target.value)}
                    placeholder="Ship Pincode"
                    className="border border-slate-300 px-2.5 py-1.5 font-mono disabled:bg-slate-100"
                  />
                  <input
                    disabled={sameAsBuyer}
                    value={sameAsBuyer ? partyGstin : consigneeGstin}
                    onChange={(e) => setConsigneeGstin(e.target.value.toUpperCase())}
                    placeholder="Consignee GSTIN"
                    className="col-span-2 border border-slate-300 px-2.5 py-1.5 font-mono uppercase disabled:bg-slate-100"
                  />
                </div>
              </div>
            </div>

            <div className="bg-slate-100 px-4 py-2 flex justify-between items-center border-t">
              <div className="flex items-center gap-2">
                <span>Place of Supply Mode:</span>
                <select
                  value={supplyMode}
                  onChange={(e) => setSupplyMode(e.target.value as typeof supplyMode)}
                  className="border border-slate-300 bg-white px-2 py-1"
                >
                  <option value="AUTO">Auto ({isInterState ? "IGST" : "CGST+SGST"})</option>
                  <option value="INTRA">Intra-State (CGST+SGST)</option>
                  <option value="INTER">Inter-State (IGST)</option>
                </select>
              </div>
              <button
                type="button"
                onClick={() => setShowPartyDetailsModal(false)}
                className="bg-[#2b5c8f] px-4 py-1.5 font-bold text-white"
              >
                A: Accept Party Details
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Tally Dispatch Details */}
      {showDispatchModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-xl border-2 border-[#2b5c8f] bg-white text-slate-900 shadow-2xl text-xs">
            <div className="bg-[#2b5c8f] text-white px-4 py-2 font-bold">
              Dispatch Details (Syncs with Invoice &amp; e-Way Bill)
            </div>
            <div className="p-4 grid grid-cols-2 gap-2.5">
              <input
                value={deliveryNoteNo}
                onChange={(e) => setDeliveryNoteNo(e.target.value)}
                placeholder="Delivery Note No(s)"
                className="border border-slate-300 px-2.5 py-1.5"
              />
              <input
                value={dispatchDocNo}
                onChange={(e) => setDispatchDocNo(e.target.value)}
                placeholder="Dispatch Doc No."
                className="border border-slate-300 px-2.5 py-1.5"
              />
              <input
                value={dispatchedThrough}
                onChange={(e) => setDispatchedThrough(e.target.value)}
                placeholder="Dispatched through (Road/Transporter)"
                className="border border-slate-300 px-2.5 py-1.5"
              />
              <input
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
                placeholder="Destination"
                className="border border-slate-300 px-2.5 py-1.5"
              />
              <input
                value={carrierAgent}
                onChange={(e) => setCarrierAgent(e.target.value)}
                placeholder="Carrier Name/Agent"
                className="border border-slate-300 px-2.5 py-1.5"
              />
              <input
                value={lrNo}
                onChange={(e) => setLrNo(e.target.value)}
                placeholder="Bill of Lading/LR-RR No."
                className="border border-slate-300 px-2.5 py-1.5"
              />
              <input
                type="date"
                value={lrDate}
                onChange={(e) => setLrDate(e.target.value)}
                className="border border-slate-300 px-2.5 py-1.5"
              />
              <input
                value={ewbVehicleNo}
                onChange={(e) => setEwbVehicleNo(e.target.value.toUpperCase())}
                placeholder="Motor Vehicle No."
                className="border border-amber-400 bg-[#fef3c7] px-2.5 py-1.5 font-mono uppercase font-semibold"
              />
            </div>
            <div className="bg-slate-100 px-4 py-2 flex justify-end gap-2 border-t">
              <button
                type="button"
                onClick={() => setShowDispatchModal(false)}
                className="bg-[#2b5c8f] px-4 py-1.5 font-bold text-white"
              >
                A: Accept Dispatch Details
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Tally Voucher Series Create / Modify */}
      {showNewSeriesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleCreateVoucherSeries}
            className="w-full max-w-md border-2 border-[#2b5c8f] bg-white text-slate-900 shadow-2xl text-xs"
          >
            <div className="bg-[#2b5c8f] text-white px-4 py-2 font-bold">
              {editingSeriesId ? "Alter Voucher Series" : "Create New Sales Voucher Series"}
            </div>
            <div className="p-4 space-y-3">
              <div>
                <label className="block font-semibold mb-1">Voucher Series Name</label>
                <input
                  required
                  value={newSeriesName}
                  onChange={(e) => setNewSeriesName(e.target.value)}
                  placeholder="e.g. Sales Tax Invoice"
                  className="w-full border border-slate-300 px-3 py-1.5"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Number Prefix</label>
                  <input
                    required
                    value={newSeriesPrefix}
                    onChange={(e) => setNewSeriesPrefix(e.target.value.toUpperCase())}
                    placeholder="INO"
                    className="w-full border border-slate-300 px-3 py-1.5 font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">GST Doc Type</label>
                  <select
                    value={newSeriesDocType}
                    onChange={(e) => setNewSeriesDocType(e.target.value as VoucherSeries["docType"])}
                    className="w-full border border-slate-300 px-2 py-1.5"
                  >
                    <option value="TAX_INVOICE">Tax Invoice</option>
                    <option value="BILL_OF_SUPPLY">Bill of Supply (0%)</option>
                    <option value="DELIVERY_CHALLAN">Delivery Challan</option>
                    <option value="SELF_INVOICE">Self-Invoice (RCM)</option>
                  </select>
                </div>
              </div>
            </div>
            <div className="bg-slate-100 px-4 py-2 flex justify-end gap-2 border-t">
              <button type="button" onClick={() => setShowNewSeriesModal(false)} className="border px-3 py-1">
                Quit
              </button>
              <button type="submit" className="bg-[#2b5c8f] px-4 py-1 font-bold text-white">
                Accept
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Tally Ledger Creation / Alteration */}
      {showNewLedgerModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleCreateLedger}
            className="w-full max-w-md border-2 border-[#2b5c8f] bg-white text-slate-900 shadow-2xl text-xs"
          >
            <div className="bg-[#2b5c8f] text-white px-4 py-2 font-bold">
              {editingAccountId ? "Ledger Alteration" : "Ledger Creation"}
            </div>
            <div className="p-4 space-y-3">
              <div>
                <label className="block font-semibold mb-1">Name *</label>
                <input
                  required
                  value={newLedgerName}
                  onChange={(e) => setNewLedgerName(e.target.value)}
                  placeholder="e.g. Sale A/c / Freight Charges / Output CGST"
                  className="w-full border border-amber-400 bg-[#fef3c7] px-3 py-1.5 font-semibold"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Nature / Group</label>
                  <select
                    value={newLedgerGroup}
                    onChange={(e) => setNewLedgerGroup(e.target.value as typeof newLedgerGroup)}
                    className="w-full border border-slate-300 px-2 py-1.5"
                  >
                    <option value="REVENUE">Sales / Direct Incomes</option>
                    <option value="EXPENSE">Purchase / Expenses</option>
                    <option value="ASSET">Debtors / Bank / Assets</option>
                    <option value="LIABILITY">Creditors / Duties &amp; Taxes</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">GL Code</label>
                  <input
                    value={newLedgerCode}
                    onChange={(e) => setNewLedgerCode(e.target.value)}
                    placeholder="Auto"
                    className="w-full border border-slate-300 px-3 py-1.5 font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Under (Group)</label>
                  <input
                    value={newLedgerSubGroup}
                    onChange={(e) => setNewLedgerSubGroup(e.target.value)}
                    className="w-full border border-slate-300 px-3 py-1.5"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Opening Balance (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={newLedgerOpening}
                    onChange={(e) => setNewLedgerOpening(e.target.value)}
                    className="w-full border border-slate-300 px-3 py-1.5 font-mono"
                  />
                </div>
              </div>
            </div>
            <div className="bg-slate-100 px-4 py-2 flex justify-end gap-2 border-t">
              <button
                type="button"
                onClick={() => {
                  setEditingAccountId(null);
                  setShowNewLedgerModal(null);
                }}
                className="border px-3 py-1"
              >
                Quit
              </button>
              <button type="submit" disabled={busy} className="bg-[#2b5c8f] px-4 py-1 font-bold text-white">
                {editingAccountId ? "A: Accept Alteration" : "A: Accept Ledger"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Tally F12: Configuration */}
      {showF12Modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-xl border-2 border-[#2b5c8f] bg-white text-slate-900 shadow-2xl text-xs">
            <div className="bg-[#2b5c8f] text-white px-4 py-2 font-bold">
              F12: Configuration (Voucher Entry)
            </div>
            <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-2">
              {(
                [
                  ["Provide Buyer & Consignee details", f12ProvideBuyer, setF12ProvideBuyer],
                  ["Provide Dispatch & LR details", f12ProvideDispatch, setF12ProvideDispatch],
                  ["Show Current Balance of Ledgers", f12ShowCurBalance, setF12ShowCurBalance],
                  ["Provide Rate Inclusive of Tax", f12RateInclusiveTax, setF12RateInclusiveTax],
                  ["Provide Cash / Trade Discount", f12ShowDiscountCol, setF12ShowDiscountCol],
                  ["Auto-open GST Verify on Item Entry", f12PopupGstOnItem, setF12PopupGstOnItem],
                  ["Prompt e-Way Bill after saving", f12PromptEwayOnSave, setF12PromptEwayOnSave],
                ] as Array<[string, boolean, (val: boolean) => void]>
              ).map(([label, val, setter]) => (
                <label
                  key={label}
                  className="flex items-center justify-between border border-slate-200 px-3 py-1.5 cursor-pointer hover:bg-[#fef3c7]"
                >
                  <span>{label}</span>
                  <span className="font-bold text-[#2b5c8f]">
                    <input
                      type="checkbox"
                      className="mr-1.5"
                      checked={val}
                      onChange={(e) => setter(e.target.checked)}
                    />
                    {val ? "Yes" : "No"}
                  </span>
                </label>
              ))}
            </div>
            <div className="bg-slate-100 px-4 py-2 flex justify-end border-t">
              <button
                type="button"
                onClick={() => setShowF12Modal(false)}
                className="bg-[#2b5c8f] px-4 py-1.5 font-bold text-white"
              >
                A: Accept Config
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Tally Item Allocations + GST Rate & Related Details + Extra Verification */}
      {configRowId && (() => {
        const target = rows.find((x) => x.id === configRowId);
        if (!target) return null;
        const rateNum = Number(target.gstRate) || 0;
        const txAmt = (Number(target.qty) || 0) * (Number(target.rate) || 0) * (1 - (Number(target.discountPct) || 0) / 100);
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="w-full max-w-2xl border-2 border-[#2b5c8f] bg-white text-slate-900 shadow-2xl text-xs max-h-[92vh] overflow-y-auto">
              <div className="bg-[#2b5c8f] text-white px-4 py-2 font-bold flex items-center justify-between">
                <span>Item Allocations &amp; GST Rate and Related Details — {target.description || "Stock Item"}</span>
                <button
                  type="button"
                  disabled={rowVerifyLoading}
                  onClick={() => handleVerifyRowGst(target)}
                  className="rounded bg-amber-400 px-2.5 py-0.5 text-[11px] font-bold text-slate-950 hover:bg-amber-300 flex items-center gap-1"
                >
                  <Sparkles className="h-3 w-3" />
                  {rowVerifyLoading ? "Verifying..." : "Extra Verify GST (ML)"}
                </button>
              </div>

              <div className="p-4 space-y-3">
                {/* Item Allocations Sub-Table */}
                <div className="border border-slate-300 p-2.5 bg-[#fafcf5]">
                  <div className="font-bold text-[#2b5c8f] mb-2">
                    Item Allocations for : {target.description || "Item"}
                  </div>
                  <div className="grid grid-cols-5 gap-2">
                    <div>
                      <label className="block text-[10px] text-slate-500">Godown</label>
                      <input
                        value={target.godown}
                        onChange={(e) => updateRow(target.id, { godown: e.target.value })}
                        className="w-full border border-slate-300 bg-white px-2 py-1"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-500">Quantity</label>
                      <input
                        type="number"
                        step="0.01"
                        value={target.qty}
                        onChange={(e) => updateRow(target.id, { qty: e.target.value })}
                        className="w-full border border-slate-300 bg-white px-2 py-1 text-right font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-500">Rate</label>
                      <input
                        type="number"
                        step="0.01"
                        value={target.rate}
                        onChange={(e) => updateRow(target.id, { rate: e.target.value })}
                        className="w-full border border-amber-400 bg-[#fef3c7] px-2 py-1 text-right font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-500">per</label>
                      <select
                        value={target.unit}
                        onChange={(e) => updateRow(target.id, { unit: e.target.value })}
                        className="w-full border border-slate-300 bg-white px-2 py-1"
                      >
                        <option value="pcs">pcs</option>
                        <option value="NOS">NOS</option>
                        <option value="KGS">KGS</option>
                        <option value="BOX">BOX</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-500">Amount</label>
                      <div className="border border-slate-200 bg-slate-50 px-2 py-1 text-right font-mono font-bold">
                        ₹{formatInr(txAmt)}
                      </div>
                    </div>
                  </div>
                </div>

                {/* GST Rate and Related Details */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 mb-1">GST Rate details</label>
                    <select
                      value={target.rateSource}
                      onChange={(e) =>
                        updateRow(target.id, { rateSource: e.target.value as InvoiceItemRow["rateSource"] })
                      }
                      className="w-full border border-slate-300 px-2 py-1"
                    >
                      <option value="As per Masters/Company">As per Masters/Company</option>
                      <option value="Specify Details Here">Specify Details Here</option>
                      <option value="Use GST Classification">Use GST Classification</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Nature of transaction</label>
                    <select
                      value={target.natureOfTransaction}
                      onChange={(e) =>
                        updateRow(target.id, { natureOfTransaction: e.target.value as InvoiceItemRow["natureOfTransaction"] })
                      }
                      className="w-full border border-slate-300 px-2 py-1"
                    >
                      <option value="System Inferred">System Inferred ({isInterState ? "Interstate" : "Local Sales - Taxable"})</option>
                      <option value="Local Sales - Taxable">Local Sales - Taxable</option>
                      <option value="Interstate Sales - Taxable">Interstate Sales - Taxable</option>
                      <option value="Exports - Zero-Rated">Exports - Zero-Rated</option>
                      <option value="RCM Supply">RCM Supply</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Taxability Type</label>
                    <select
                      value={target.taxabilityType}
                      onChange={(e) =>
                        updateRow(target.id, {
                          taxabilityType: e.target.value as InvoiceItemRow["taxabilityType"],
                          gstRate: e.target.value === "Taxable" ? target.gstRate : "0",
                        })
                      }
                      className="w-full border border-slate-300 px-2 py-1"
                    >
                      <option value="Taxable">Taxable</option>
                      <option value="Exempt">Exempt</option>
                      <option value="Nil Rated">Nil Rated</option>
                      <option value="Non-GST">Non-GST</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Type of Supply</label>
                    <select
                      value={target.supplyType}
                      onChange={(e) =>
                        updateRow(target.id, { supplyType: e.target.value as InvoiceItemRow["supplyType"] })
                      }
                      className="w-full border border-slate-300 px-2 py-1"
                    >
                      <option value="Goods">Goods</option>
                      <option value="Services">Services</option>
                      <option value="Capital Goods">Capital Goods</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">
                      IGST {rateNum}% (CGST {rateNum / 2}% + SGST {rateNum / 2}%)
                    </label>
                    <select
                      value={target.gstRate}
                      disabled={target.taxabilityType !== "Taxable"}
                      onChange={(e) => updateRow(target.id, { gstRate: e.target.value })}
                      className="w-full border border-slate-300 px-2 py-1 font-mono"
                    >
                      <option value="0">0%</option>
                      <option value="3">3%</option>
                      <option value="5">5%</option>
                      <option value="12">12%</option>
                      <option value="18">18%</option>
                      <option value="28">28%</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">Cess Rate (%)</label>
                    <input
                      type="number"
                      step="0.5"
                      value={target.cessRate}
                      onChange={(e) => updateRow(target.id, { cessRate: e.target.value })}
                      className="w-full border border-slate-300 px-2 py-1 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">HSN / SAC</label>
                    <input
                      value={target.hsnCode}
                      onChange={(e) => updateRow(target.id, { hsnCode: e.target.value })}
                      className="w-full border border-slate-300 px-2 py-1 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 mb-1">HSN Description</label>
                    <input
                      value={target.hsnDescription}
                      onChange={(e) => updateRow(target.id, { hsnDescription: e.target.value })}
                      className="w-full border border-slate-300 px-2 py-1"
                    />
                  </div>
                </div>

                {/* Sec 15 Override + RCM */}
                <div className="border border-amber-400 bg-amber-50 p-2.5 space-y-2">
                  <label className="flex items-center justify-between font-semibold cursor-pointer">
                    <span>Override Taxable Value (Sec 15 Custom Valuation — Sales Amt: ₹{formatInr(txAmt)})</span>
                    <input
                      type="checkbox"
                      checked={target.useCustomTaxable}
                      onChange={(e) =>
                        updateRow(target.id, {
                          useCustomTaxable: e.target.checked,
                          customTaxableValue: e.target.checked ? target.customTaxableValue || String(txAmt.toFixed(2)) : "",
                        })
                      }
                    />
                  </label>
                  {target.useCustomTaxable && (
                    <input
                      type="number"
                      step="0.01"
                      value={target.customTaxableValue}
                      onChange={(e) => updateRow(target.id, { customTaxableValue: e.target.value })}
                      placeholder="Custom Taxable Value ₹"
                      className="w-full border border-amber-500 bg-white px-2 py-1 font-mono font-bold"
                    />
                  )}
                  <label className="flex items-center justify-between font-semibold text-rose-800 cursor-pointer pt-1 border-t border-amber-200">
                    <span>Applicable for Reverse Charge (RCM Sec 9(3))</span>
                    <input
                      type="checkbox"
                      checked={target.isRcm}
                      onChange={(e) => updateRow(target.id, { isRcm: e.target.checked })}
                    />
                  </label>
                </div>

                {rowVerifyResult && (
                  <pre className="border border-sky-300 bg-sky-50 p-2 max-h-32 overflow-auto font-mono text-[11px]">
                    {JSON.stringify(rowVerifyResult, null, 2)}
                  </pre>
                )}
              </div>

              <div className="bg-slate-100 px-4 py-2 flex justify-end border-t">
                <button
                  type="button"
                  onClick={() => setConfigRowId(null)}
                  className="bg-[#2b5c8f] px-4 py-1.5 font-bold text-white"
                >
                  A: Accept Item &amp; GST
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Modal: Tally Party / Debtor Ledger Creation & Modification (Mobile, Email, Bank, GSTIN Fetch) */}
      {showNewPartyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleCreatePartyInline}
            className="w-full max-w-3xl border-2 border-[#2b5c8f] bg-white text-slate-900 shadow-2xl text-xs max-h-[92vh] overflow-y-auto"
          >
            <div className="bg-[#2b5c8f] text-white px-4 py-2 font-bold flex items-center justify-between">
              <span>{editingPartyId ? "Party Ledger Alteration" : "Party Ledger Creation (Sundry Debtor / Creditor)"}</span>
              <select
                value={newPartyType}
                onChange={(e) => setNewPartyType(e.target.value as typeof newPartyType)}
                className="bg-[#1e4074] border border-sky-400/40 px-2 py-0.5 text-white"
              >
                <option value="CUSTOMER">Sundry Debtors (Customer)</option>
                <option value="VENDOR">Sundry Creditors (Vendor)</option>
                <option value="BOTH">Customer &amp; Vendor</option>
              </select>
            </div>

            <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Left Pane: Name, Contact, Credit */}
              <div className="space-y-2.5 border-r border-slate-200 pr-2">
                <div>
                  <label className="block font-semibold mb-0.5">Name *</label>
                  <input
                    required
                    value={newPartyName}
                    onChange={(e) => setNewPartyName(e.target.value)}
                    placeholder="Party / Company Legal Name"
                    className="w-full border border-amber-400 bg-[#fef3c7] px-2.5 py-1.5 font-semibold"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-semibold mb-0.5">Mobile / Phone No.</label>
                    <input
                      value={newPartyPhone}
                      onChange={(e) => setNewPartyPhone(e.target.value)}
                      placeholder="+91 98..."
                      className="w-full border border-slate-300 px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-0.5">Email ID</label>
                    <input
                      type="email"
                      value={newPartyEmail}
                      onChange={(e) => setNewPartyEmail(e.target.value)}
                      placeholder="accounts@party.com"
                      className="w-full border border-slate-300 px-2.5 py-1.5"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block font-semibold mb-0.5">Credit Limit ₹</label>
                    <input
                      type="number"
                      value={newPartyCreditLimit}
                      onChange={(e) => setNewPartyCreditLimit(e.target.value)}
                      className="w-full border border-slate-300 px-2 py-1 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-0.5">Credit Days</label>
                    <input
                      type="number"
                      value={newPartyTerms}
                      onChange={(e) => setNewPartyTerms(e.target.value)}
                      className="w-full border border-slate-300 px-2 py-1 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold mb-0.5">Status</label>
                    <select
                      value={newPartyCreditStatus}
                      onChange={(e) => setNewPartyCreditStatus(e.target.value as typeof newPartyCreditStatus)}
                      className="w-full border border-slate-300 px-1.5 py-1"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="HOLD">HOLD</option>
                      <option value="BLOCKED">BLOCKED</option>
                    </select>
                  </div>
                </div>
                <div className="flex gap-4 pt-1">
                  <label className="inline-flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" checked={newPartyTds} onChange={(e) => setNewPartyTds(e.target.checked)} />
                    Is TDS Deductible
                  </label>
                  <label className="inline-flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" checked={newPartyTcs} onChange={(e) => setNewPartyTcs(e.target.checked)} />
                    TCS Applicable
                  </label>
                </div>
              </div>

              {/* Right Pane: Tax Registration (GSTIN + Fetch) & Banking Details */}
              <div className="space-y-2.5">
                <div className="font-bold text-[#2b5c8f] border-b pb-0.5">Tax Registration &amp; Banking Details</div>
                <div>
                  <div className="flex justify-between mb-0.5">
                    <label className="font-semibold">GSTIN/UIN</label>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleFetchPartyByGstin}
                      className="text-[#2b5c8f] font-bold hover:underline"
                    >
                      L: Fetch Details Using GSTIN/UIN
                    </button>
                  </div>
                  <input
                    value={newPartyGstin}
                    onChange={(e) => setNewPartyGstin(e.target.value.toUpperCase())}
                    placeholder="07BILPS2505J1Z1"
                    className="w-full border border-slate-300 px-2.5 py-1.5 font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-0.5">PAN / IT No.</label>
                  <input
                    value={newPartyPan}
                    onChange={(e) => setNewPartyPan(e.target.value.toUpperCase())}
                    placeholder="BILPS2505J"
                    className="w-full border border-slate-300 px-2.5 py-1.5 font-mono uppercase"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2 pt-1">
                  <input
                    value={newPartyBankName}
                    onChange={(e) => setNewPartyBankName(e.target.value)}
                    placeholder="Bank Name"
                    className="border border-slate-300 px-2 py-1.5"
                  />
                  <input
                    value={newPartyBankAcc}
                    onChange={(e) => setNewPartyBankAcc(e.target.value)}
                    placeholder="Bank A/c No."
                    className="border border-slate-300 px-2 py-1.5 font-mono"
                  />
                  <input
                    value={newPartyBankIfsc}
                    onChange={(e) => setNewPartyBankIfsc(e.target.value.toUpperCase())}
                    placeholder="IFSC Code"
                    className="border border-slate-300 px-2 py-1.5 font-mono uppercase"
                  />
                </div>
              </div>
            </div>

            <div className="bg-slate-100 px-4 py-2 flex justify-end gap-2 border-t">
              <button
                type="button"
                onClick={() => {
                  setEditingPartyId(null);
                  setShowNewPartyModal(false);
                }}
                className="border px-3 py-1.5"
              >
                Q: Quit
              </button>
              <button
                type="submit"
                disabled={busy}
                className="bg-[#2b5c8f] px-4 py-1.5 font-bold text-white"
              >
                {editingPartyId ? "A: Accept Alteration" : "A: Accept & Select Party"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Inline Tally Stock Item Creation (Alt+C) */}
      {showNewStockItemModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleCreateStockItemInline}
            className="w-full max-w-md border-2 border-[#2b5c8f] bg-white text-slate-900 shadow-2xl text-xs"
          >
            <div className="bg-[#2b5c8f] text-white px-4 py-2 font-bold flex justify-between">
              <span>Stock Item Creation (Alt+C)</span>
              <button type="button" onClick={() => setShowNewStockItemModal(false)}>
                ✕
              </button>
            </div>
            <div className="p-4 space-y-2.5">
              <div>
                <label className="block font-semibold mb-0.5">Name *</label>
                <input
                  required
                  value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                  placeholder="e.g. Car Decoration Light"
                  className="w-full border border-amber-400 bg-[#fef3c7] px-2.5 py-1.5 font-bold"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-0.5">SKU / Part No.</label>
                  <input
                    value={newItemSku}
                    onChange={(e) => setNewItemSku(e.target.value.toUpperCase())}
                    placeholder="AUTO"
                    className="w-full border border-slate-300 px-2.5 py-1.5 font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-0.5">Units</label>
                  <select
                    value={newItemUnit}
                    onChange={(e) => setNewItemUnit(e.target.value)}
                    className="w-full border border-slate-300 px-2 py-1.5"
                  >
                    <option value="pcs">pcs</option>
                    <option value="NOS">NOS</option>
                    <option value="KGS">KGS</option>
                    <option value="BOX">BOX</option>
                    <option value="MTR">MTR</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-0.5">HSN/SAC</label>
                  <input
                    value={newItemHsn}
                    onChange={(e) => setNewItemHsn(e.target.value)}
                    className="w-full border border-slate-300 px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-0.5">GST Rate %</label>
                  <select
                    value={newItemGstRate}
                    onChange={(e) => setNewItemGstRate(e.target.value)}
                    className="w-full border border-slate-300 px-2 py-1.5 font-mono"
                  >
                    <option value="0">0%</option>
                    <option value="5">5%</option>
                    <option value="12">12%</option>
                    <option value="18">18%</option>
                    <option value="28">28%</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold mb-0.5">Opening Qty</label>
                  <input
                    type="number"
                    step="0.01"
                    value={newItemOpeningQty}
                    onChange={(e) => setNewItemOpeningQty(e.target.value)}
                    className="w-full border border-slate-300 px-2.5 py-1.5 text-right font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-0.5">Standard Rate / Cost ₹</label>
                  <input
                    type="number"
                    step="0.01"
                    value={newItemRate}
                    onChange={(e) => setNewItemRate(e.target.value)}
                    className="w-full border border-slate-300 px-2.5 py-1.5 text-right font-mono"
                  />
                </div>
              </div>
            </div>
            <div className="bg-slate-100 px-4 py-2 flex justify-end gap-2 border-t">
              <button
                type="button"
                onClick={() => setShowNewStockItemModal(false)}
                className="border px-3 py-1.5"
              >
                Q: Quit
              </button>
              <button
                type="submit"
                disabled={busy}
                className="bg-[#2b5c8f] px-4 py-1.5 font-bold text-white"
              >
                A: Accept Item
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
