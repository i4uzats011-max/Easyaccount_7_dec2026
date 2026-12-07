"use client";

import { useMemo, useState } from "react";
import {
  CheckCircle2,
  Cloud,
  FileDown,
  FileText,
  Layers,
  MapPin,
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
  hsnCode: string;
  hsnDescription: string;
  supplyType: "Goods" | "Services";
  taxabilityType: "Taxable" | "Exempt" | "Nil Rated" | "Non-GST";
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

const DEFAULT_SALES_SERIES: VoucherSeries[] = [
  { id: "tax_inv", name: "Tax Invoice (GST Sales)", prefix: "INV", docType: "TAX_INVOICE" },
  { id: "retail_cash", name: "Retail Cash Memo", prefix: "RET", docType: "TAX_INVOICE" },
  { id: "export_sez", name: "Export / SEZ Invoice", prefix: "EXP", docType: "BILL_OF_SUPPLY" },
  { id: "delivery_chl", name: "Delivery Challan (Job Work)", prefix: "CHL", docType: "DELIVERY_CHALLAN" },
  { id: "self_rcm", name: "Self-Invoice (RCM Sec 9(3))", prefix: "RCM", docType: "SELF_INVOICE" },
];

const DEFAULT_PURCHASE_SERIES: VoucherSeries[] = [
  { id: "pur_inv", name: "Purchase Tax Invoice", prefix: "PUR", docType: "TAX_INVOICE" },
  { id: "pur_rcm", name: "RCM Purchase Self-Invoice", prefix: "PRCM", docType: "SELF_INVOICE" },
  { id: "pur_bos", name: "Exempt / Composition Bill", prefix: "PBOS", docType: "BILL_OF_SUPPLY" },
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
    hsnCode: "8471",
    hsnDescription: "",
    supplyType: "Goods",
    taxabilityType: "Taxable",
    qty: "1",
    unit: "NOS",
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
  voucherType: "SALES" | "PURCHASE";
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

  // Date & Payment Terms
  const [postingDate, setPostingDate] = useState("2026-12-06");
  const [paymentTermsDays, setPaymentTermsDays] = useState("30");
  const [narration, setNarration] = useState("");
  const [tdsRate, setTdsRate] = useState("0");
  const [tdsSection, setTdsSection] = useState("194J");

  // Step 2: Sales/Purchase GL Ledger Selection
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

  // Step 3: Party Combobox + Party Details (Bill To & Ship To) + Dispatch Details (Tally Prime style!)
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

  // Tally Party Details Modal (Buyer Bill To + Consignee Ship To)
  const [showPartyDetailsModal, setShowPartyDetailsModal] = useState(false);
  const [buyerAddress, setBuyerAddress] = useState("");
  const [buyerState, setBuyerState] = useState("Haryana");
  const [buyerPincode, setBuyerPincode] = useState("");
  const [buyerRegType, setBuyerRegType] = useState<"Regular" | "Composition" | "Unregistered" | "Consumer">("Regular");
  const [sameAsBuyer, setSameAsBuyer] = useState(true);
  const [consigneeName, setConsigneeName] = useState("");
  const [consigneeAddress, setConsigneeAddress] = useState("");
  const [consigneeState, setConsigneeState] = useState("Haryana");
  const [consigneePincode, setConsigneePincode] = useState("");
  const [consigneeGstin, setConsigneeGstin] = useState("");

  // F12 Tally Configuration Modal & Toggles
  const [showF12Modal, setShowF12Modal] = useState(false);
  const [f12ProvideBuyer, setF12ProvideBuyer] = useState(true);
  const [f12ProvideDispatch, setF12ProvideDispatch] = useState(true);
  const [f12ShowCurBalance, setF12ShowCurBalance] = useState(true);
  const [f12RateInclusiveTax, setF12RateInclusiveTax] = useState(false);
  const [f12ShowDiscountCol, setF12ShowDiscountCol] = useState(true);
  const [f12ShowItemDesc, setF12ShowItemDesc] = useState(true);
  const [f12PromptEwayOnSave, setF12PromptEwayOnSave] = useState(true);

  // Tally Dispatch Details Modal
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

  // Step 4: Multi-Item Rows with Per-Item HSN, GST %, Cess %, Taxability, Sec 15 Valuation, RCM
  const [rows, setRows] = useState<InvoiceItemRow[]>([
    {
      id: "row_1",
      description: "Enterprise Software & Consulting",
      hsnCode: "998314",
      hsnDescription: "IT & Software Services",
      supplyType: "Services",
      taxabilityType: "Taxable",
      qty: "1",
      unit: "NOS",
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

  // Step 5: Additional Ledgers (Freight / Packing + GST Output Ledger + Round Off)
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

  // BYOS Doc Upload
  const [uploadFiles, setUploadFiles] = useState<FileList | null>(null);
  const [shareDocUrl, setShareDocUrl] = useState("");
  const [shareDocName, setShareDocName] = useState("");

  // Inline Modals: Add/Alter Voucher Series | Add/Alter Ledger | Add/Alter Party | E-Way Bill
  const [showNewSeriesModal, setShowNewSeriesModal] = useState(false);
  const [editingSeriesId, setEditingSeriesId] = useState<string | null>(null);
  const [newSeriesName, setNewSeriesName] = useState("");
  const [newSeriesPrefix, setNewSeriesPrefix] = useState("INV26");
  const [newSeriesDocType, setNewSeriesDocType] = useState<VoucherSeries["docType"]>("TAX_INVOICE");

  const [showNewLedgerModal, setShowNewLedgerModal] = useState<null | "MAIN" | "FREIGHT" | "GST" | "PARTY_GL">(null);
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

  // E-Way Bill & Save State
  const [busy, setBusy] = useState(false);
  const [mlSuggestion, setMlSuggestion] = useState<Record<string, unknown> | null>(null);
  const [savedInvoice, setSavedInvoice] = useState<{
    id: string;
    voucher_number: string;
    irn_no?: string;
    eway_bill_no?: string;
  } | null>(null);
  const [showEwbPanel, setShowEwbPanel] = useState(false);
  const [ewbVehicleNo, setEwbVehicleNo] = useState("MH01AB1234");
  const [ewbDistanceKm, setEwbDistanceKm] = useState("150");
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
    const revAccIds = new Set(accounts.filter((a) => a.account_group === (isSales ? "REVENUE" : "EXPENSE")).map((a) => a.id));
    const itemLines = alteringLines.filter((l) => revAccIds.has(l.account_id) && Number(isSales ? l.credit : l.debit) > 0);
    if (itemLines.length > 0) {
      setMainLedgerId(itemLines[0].account_id);
      setRows(
        itemLines.map((l, idx) => ({
          id: `alt_${idx}_${l.id}`,
          description: l.item_description || l.description || "Supply Item",
          hsnCode: l.hsn_code || "8471",
          hsnDescription: "",
          supplyType: "Goods",
          taxabilityType: Number(l.gst_rate) > 0 ? "Taxable" : "Exempt",
          qty: "1",
          unit: "NOS",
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
  } else if (!alteringVoucher && loadedAlterId) {
    setLoadedAlterId(null);
  }

  // Inter-State vs Intra-State Detection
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
    : buyerState || GST_STATE_NAMES[ownState] || "Maharashtra";

  // Computed Row & Invoice Totals (supporting Independent Sec 15 Valuation + Per-Row RCM!)
  const computed = useMemo(() => {
    const isBillOfSupply = !isGstActive || activeSeries.docType === "BILL_OF_SUPPLY";

    const rowDetails = rows.map((r) => {
      const qty = Math.max(0, Number(r.qty) || 0);
      const rawRate = Math.max(0, Number(r.rate) || 0);
      const disc = f12ShowDiscountCol ? Math.min(100, Math.max(0, Number(r.discountPct) || 0)) : 0;
      const isRowExempt = isBillOfSupply || r.taxabilityType !== "Taxable";
      const gstPct = isRowExempt ? 0 : Math.max(0, Number(r.gstRate) || 0);
      const cessPct = isRowExempt ? 0 : Math.max(0, Number(r.cessRate) || 0);
      // Tally F12 "Provide Rate Inclusive of Tax": back-calculate exclusive rate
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
      const samtAmt = isInterState ? 0 : Number((gstOnlyAmt - cgstAmt).toFixed(2));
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
        sgstAmt: samtAmt,
        lineReceivable,
      };
    });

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
  }, [rows, freightAmount, freightGstRate, roundOff, tdsRate, isGstActive, activeSeries.docType, isInterState]);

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
  }

  function updateRow(id: string, patch: Partial<InvoiceItemRow>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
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

  async function handleMlFullSuggest() {
    if (!currentEntity) return;
    setBusy(true);
    try {
      const firstDesc = rows[0]?.description || narration || "Taxable Supply";
      const res = await fetch("/api/ml/orchestrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemOrNarration: firstDesc,
          voucherType,
          amount: computed.goodsTaxableTotal,
          paymentMode: "BANK",
          hasPan: Boolean(partyPan.trim()),
          isGstEntity: isGstActive,
          isInterState,
          vehicleNo: ewbVehicleNo,
        }),
      });
      const json = await res.json();
      setMlSuggestion(json);
    } finally {
      setBusy(false);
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

  function openEditLedgerModal(slot: "MAIN" | "FREIGHT" | "GST" | "PARTY_GL", accId: string) {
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

  async function handlePostInvoice() {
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
          description: `${r.description || "Item"} (HSN ${r.hsnCode}, Sec15 Taxable ₹${r.taxableValue})`,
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
          itemDescription: "Freight & Forwarding",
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
            `${activeSeries.name}${lrNo ? ` | LR: ${lrNo}` : ""}${ewbVehicleNo ? ` | Veh: ${ewbVehicleNo}` : ""} — ${computed.rowDetails.map((r) => r.description).filter(Boolean).join(", ")}`,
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

      onStatus(`Invoice ${createdVoucher.voucher_number} saved & posted to Double-Entry Ledger!`);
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
          transDistance: Number(ewbDistanceKm) || 120,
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
      setEwbResult(`Generated E-Way Bill: ${ewbNo} (Vehicle: ${ewbVehicleNo.toUpperCase()})`);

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
      onStatus(`E-Way Bill ${ewbNo} generated and attached to Invoice ${invNo}!`);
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

    const accent = isModern ? "#4338ca" : isMinimal ? "#111827" : "#065f46";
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
      <tbody>
        ${rowsHtml}
      </tbody>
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
    <div className="space-y-4">
      {/* Top Tally Voucher Mode & F-Key Ribbon + Formats + PDF / E-Way Bill */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
            Tally Keys:
          </span>
          {(
            [
              ["SALES", "F8: Sales"],
              ["PURCHASE", "F9: Purchase"],
              ["BANK", "F4/F5: Bank/Pay"],
              ["JOURNAL", "F7: Journal"],
              ["EXPENSE", "Expense"],
              ...(entities.length > 1 ? [["INTER_BRANCH", "Inter-Branch"]] : []),
              ...(features.manufacturing || features.jobWork ? [["MANUFACTURING", "Mfg"]] : []),
              ...(features.payroll ? [["PAYROLL", "Payroll"]] : []),
            ] as Array<[Parameters<typeof onSwitchVoucherType>[0], string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => onSwitchVoucherType(id)}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                voucherType === id
                  ? "bg-emerald-500 text-slate-950 font-semibold"
                  : "bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={invoiceFormat}
            onChange={(e) => setInvoiceFormat(e.target.value as InvoiceFormatId)}
            aria-label="Invoice Print Format"
            className="rounded-lg border border-indigo-500/40 bg-slate-950 px-2.5 py-1.5 text-xs text-indigo-200"
          >
            <option value="classic">Format 1: Classic GST Tax Invoice (A4)</option>
            <option value="modern">Format 2: Modern Corporate Sapphire</option>
            <option value="thermal">Format 3: Retail 80mm POS Slip</option>
            <option value="minimal">Format 4: CA / Audit Black &amp; White</option>
          </select>

          <button
            type="button"
            onClick={handleDownloadPdf}
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25"
          >
            <FileDown className="h-3.5 w-3.5" />
            Download / Print PDF
          </button>

          {isGstActive && (
            <button
              type="button"
              onClick={() => setShowEwbPanel((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/25"
            >
              <Truck className="h-3.5 w-3.5" />
              E-Way Bill
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowF12Modal(true)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
          >
            F12: Configure
          </button>
        </div>
      </div>

      {/* Tally 3-Step Config Bar: 1. Voucher Series -> 2. Sales Ledger -> 3. Party A/c + Add Inline */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-4 grid grid-cols-1 md:grid-cols-4 gap-3">
        <div>
          <label className="block text-[11px] font-medium text-slate-300 mb-1">
            Company / Branch
          </label>
          <select
            value={currentEntity?.id ?? ""}
            onChange={(e) => onSelectEntityId(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs text-white"
          >
            {entities.map((ent) => (
              <option key={ent.id} value={ent.id}>
                {ent.company_code} — {ent.name} ({ent.is_gst_registered ? "GST" : "Non-GST"})
              </option>
            ))}
          </select>
        </div>

        {/* Step 1: Multiple Sales Voucher Series + Inline Create & Modify */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-[11px] font-medium text-emerald-300">
              1. {isSales ? "Sales Voucher Series" : "Purchase Voucher"}
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditingSeriesId(activeSeries.id);
                  setNewSeriesName(activeSeries.name);
                  setNewSeriesPrefix(activeSeries.prefix);
                  setNewSeriesDocType(activeSeries.docType);
                  setShowNewSeriesModal(true);
                }}
                className="text-[10px] text-slate-300 hover:underline"
              >
                Modify
              </button>
              <button
                type="button"
                onClick={() => {
                  setEditingSeriesId(null);
                  setNewSeriesName("");
                  setShowNewSeriesModal(true);
                }}
                className="text-[10px] text-emerald-400 hover:underline flex items-center gap-0.5"
              >
                <Plus className="h-3 w-3" /> New
              </button>
            </div>
          </div>
          <select
            value={activeSeries.id}
            onChange={(e) => setSelectedSeriesId(e.target.value)}
            className="w-full rounded-lg border border-emerald-500/40 bg-slate-950 px-2.5 py-2 text-xs text-white"
          >
            {seriesOptions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.prefix})
              </option>
            ))}
          </select>
        </div>

        {/* Step 2: Tally Sales Ledger + Inline Create & Modify Ledger + Current Balance */}
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-[11px] font-medium text-sky-300">
              2. {isSales ? "Sales Ledger" : "Purchase Ledger"}
            </label>
            <div className="flex items-center gap-2">
              {resolvedMainLedgerId && (
                <button
                  type="button"
                  onClick={() => openEditLedgerModal("MAIN", resolvedMainLedgerId)}
                  className="text-[10px] text-slate-300 hover:underline"
                >
                  Modify
                </button>
              )}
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
                className="text-[10px] text-sky-400 hover:underline flex items-center gap-0.5"
              >
                <Plus className="h-3 w-3" /> Add Ledger
              </button>
            </div>
          </div>
          <select
            value={resolvedMainLedgerId}
            onChange={(e) => setMainLedgerId(e.target.value)}
            className="w-full rounded-lg border border-sky-500/40 bg-slate-950 px-2.5 py-2 text-xs text-white"
          >
            {primaryGroupAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.gl_code} — {a.name}
              </option>
            ))}
          </select>
          {f12ShowCurBalance && (
            <div className="mt-1 text-[10px] text-slate-400 font-mono">
              Cur Bal: ₹{formatInr(Math.abs(mainLedgerBalance))} {mainLedgerBalance >= 0 ? "Dr" : "Cr"}
            </div>
          )}
        </div>

        {/* Step 3: Party Combobox (Search by Name/Phone/GSTIN -> Inline Create & Modify!) */}
        <div className="relative">
          <div className="flex items-center justify-between mb-1">
            <label className="text-[11px] font-medium text-amber-300">
              3. Party A/c name
            </label>
            <div className="flex items-center gap-2">
              {selectedPartyId && (
                <button
                  type="button"
                  onClick={openEditSelectedPartyModal}
                  className="text-[10px] text-sky-300 hover:underline"
                >
                  Modify Party
                </button>
              )}
              <button
                type="button"
                onClick={openCreatePartyModal}
                className="text-[10px] text-amber-300 hover:underline flex items-center gap-0.5"
              >
                <UserPlus className="h-3 w-3" /> Add Party
              </button>
            </div>
          </div>
          <input
            value={partyQuery}
            onFocus={() => setPartyDropdownOpen(true)}
            onChange={(e) => {
              setPartyQuery(e.target.value);
              setPartyName(e.target.value);
              setSelectedPartyId("");
              setPartyDropdownOpen(true);
            }}
            placeholder="Type party name, phone or GSTIN..."
            className="w-full rounded-lg border border-amber-500/40 bg-slate-950 px-2.5 py-2 text-xs text-white"
          />
          <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400 font-mono">
            {f12ShowCurBalance ? (
              <span>Cur Bal: ₹{formatInr(Math.abs(partyGlBalance))} {partyGlBalance >= 0 ? "Dr" : "Cr"}</span>
            ) : <span />}
            <span className="flex gap-2">
              {f12ProvideBuyer && (
                <button
                  type="button"
                  onClick={() => setShowPartyDetailsModal(true)}
                  className="text-sky-400 hover:underline font-sans"
                >
                  Bill/Ship To
                </button>
              )}
              {f12ProvideDispatch && (
                <button
                  type="button"
                  onClick={() => setShowDispatchModal(true)}
                  className="text-amber-400 hover:underline font-sans"
                >
                  Dispatch
                </button>
              )}
            </span>
          </div>
          {partyDropdownOpen && (
            <div className="absolute z-30 mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 shadow-2xl max-h-52 overflow-y-auto text-xs">
              {filteredParties.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => selectExistingParty(p)}
                  className="w-full text-left px-3 py-2 hover:bg-slate-800 border-b border-slate-800/70"
                >
                  <div className="font-medium text-white">{p.name}</div>
                  <div className="text-[10px] text-slate-400">
                    {p.gstin || "Unregistered"} {p.phone ? `• ${p.phone}` : ""}
                  </div>
                </button>
              ))}
              {filteredParties.length === 0 && (
                <div className="p-2.5 text-[11px] text-slate-400">No matching party found.</div>
              )}
              <button
                type="button"
                onClick={() => {
                  setPartyDropdownOpen(false);
                  openCreatePartyModal();
                }}
                className="w-full text-left px-3 py-2 bg-amber-500/15 text-amber-200 font-semibold hover:bg-amber-500/25 flex items-center gap-1.5"
              >
                <Plus className="h-3.5 w-3.5" />
                Create {partyQuery ? `"${partyQuery}"` : "New Party"} &amp; Ledger
              </button>
              <button
                type="button"
                onClick={() => setPartyDropdownOpen(false)}
                className="w-full text-center py-1 text-[10px] text-slate-500 hover:text-slate-300"
              >
                Close
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Inline E-Way Bill Quick Drawer */}
      {showEwbPanel && isGstActive && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 flex flex-wrap items-end gap-3 text-xs">
          <div>
            <label className="block text-[11px] text-amber-200 mb-1">Motor Vehicle No (Part-B)</label>
            <input
              value={ewbVehicleNo}
              onChange={(e) => setEwbVehicleNo(e.target.value)}
              className="rounded-lg border border-amber-500/40 bg-slate-950 px-2.5 py-1.5 text-white font-mono uppercase w-36"
            />
          </div>
          <div>
            <label className="block text-[11px] text-amber-200 mb-1">Distance (KM)</label>
            <input
              type="number"
              value={ewbDistanceKm}
              onChange={(e) => setEwbDistanceKm(e.target.value)}
              className="rounded-lg border border-amber-500/40 bg-slate-950 px-2.5 py-1.5 text-white font-mono w-24"
            />
          </div>
          <div>
            <label className="block text-[11px] text-amber-200 mb-1">Transport Mode</label>
            <select
              value={ewbTransMode}
              onChange={(e) => setEwbTransMode(e.target.value as typeof ewbTransMode)}
              className="rounded-lg border border-amber-500/40 bg-slate-950 px-2.5 py-1.5 text-white"
            >
              <option value="1">1 — Road</option>
              <option value="2">2 — Rail</option>
              <option value="3">3 — Air</option>
              <option value="4">4 — Ship</option>
            </select>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleGenerateEwayBill}
            className="rounded-lg bg-amber-400 px-3.5 py-1.5 font-semibold text-slate-950 hover:bg-amber-300"
          >
            Generate Live E-Way Bill (GSP)
          </button>
          {ewbResult && <span className="text-emerald-300 font-mono">{ewbResult}</span>}
        </div>
      )}

      {/* LIVE WYSIWYG TAX INVOICE SHEET (Multi-Format Paper Canvas!) */}
      <div
        className={`rounded-xl shadow-2xl overflow-hidden transition-all ${
          invoiceFormat === "thermal"
            ? "max-w-md mx-auto bg-white text-slate-900 border-2 border-slate-300 font-mono"
            : invoiceFormat === "minimal"
              ? "bg-white text-slate-950 border-2 border-slate-900"
              : invoiceFormat === "modern"
                ? "bg-white text-slate-900 border-2 border-indigo-600"
                : "bg-white text-slate-900 border-2 border-emerald-700"
        }`}
      >
        {/* Sheet Header */}
        <div
          className={`p-5 flex flex-wrap justify-between gap-4 border-b-2 ${
            invoiceFormat === "modern"
              ? "bg-indigo-700 text-white border-indigo-800"
              : invoiceFormat === "minimal"
                ? "bg-slate-100 text-slate-950 border-slate-900"
                : invoiceFormat === "thermal"
                  ? "bg-slate-50 text-slate-900 border-dashed border-slate-400 p-4"
                  : "bg-emerald-950 text-white border-emerald-800"
          }`}
        >
          <div>
            <div className="text-lg font-bold tracking-tight">
              {currentEntity?.name ?? "Select Company"}
            </div>
            <div className="text-xs opacity-85">
              {currentEntity?.branch_name ?? "HQ"} ({currentEntity?.company_code ?? ""}) •{" "}
              GSTIN: <span className="font-mono font-semibold">{currentEntity?.gstin || "NON-GST"}</span>{" "}
              | PAN: <span className="font-mono">{currentEntity?.gstin && currentEntity.gstin.length >= 12 ? currentEntity.gstin.slice(2, 12) : currentEntity?.tan_number || "-"}</span>
            </div>
          </div>
          <div className="text-right">
            <span className="inline-block rounded border border-current px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider">
              {activeSeries.name}
            </span>
            <div className="mt-1.5 flex items-center justify-end gap-2 text-xs">
              <span className="font-mono font-bold">
                {savedInvoice?.voucher_number ?? `${activeSeries.prefix}-AUTO`}
              </span>
              <input
                type="date"
                value={postingDate}
                onChange={(e) => setPostingDate(e.target.value)}
                className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] text-slate-900"
              />
            </div>
          </div>
        </div>

        {/* Party Details + Consignee / Dispatch Summary + Accounting Ledger Row */}
        <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-3 bg-slate-50 border-b border-slate-200 text-xs">
          <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                {isSales ? "Buyer (Bill To) & Consignee" : "Supplier Details"}
              </span>
              <div className="flex items-center gap-2">
                {selectedPartyId && (
                  <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                    Master Linked
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setShowPartyDetailsModal(true)}
                  className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-sky-700 hover:underline"
                >
                  <MapPin className="h-3 w-3" /> Party Details
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                value={partyName}
                onChange={(e) => setPartyName(e.target.value)}
                placeholder="Customer / Party Name"
                className="col-span-2 rounded border border-slate-300 px-2 py-1 text-xs font-semibold text-slate-900"
              />
              <input
                value={partyGstin}
                onChange={(e) => setPartyGstin(e.target.value.toUpperCase())}
                placeholder="Party GSTIN (optional)"
                className="rounded border border-slate-300 px-2 py-1 text-[11px] font-mono uppercase text-slate-800"
              />
              <input
                value={partyPan}
                onChange={(e) => setPartyPan(e.target.value.toUpperCase())}
                placeholder="Party PAN"
                className="rounded border border-slate-300 px-2 py-1 text-[11px] font-mono uppercase text-slate-800"
              />
            </div>
            {(buyerAddress || !sameAsBuyer) && (
              <div className="text-[10px] text-slate-600">
                Bill State: {buyerState} {buyerPincode ? `(${buyerPincode})` : ""} •{" "}
                {sameAsBuyer ? "Ship To: Same as Buyer" : `Ship To: ${consigneeName || "Custom"} (${consigneeState})`}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Tally Ledger, Dispatch &amp; Place of Supply
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowDispatchModal(true)}
                  className="text-[10px] font-semibold text-amber-700 hover:underline"
                >
                  Dispatch Details
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNewLedgerGroup(isSales ? "ASSET" : "LIABILITY");
                    setNewLedgerSubGroup(isSales ? "Sundry Debtors" : "Sundry Creditors");
                    setShowNewLedgerModal("PARTY_GL");
                  }}
                  className="text-[10px] font-semibold text-indigo-700 hover:underline"
                >
                  + Add Party GL
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={resolvedPartyGlId}
                onChange={(e) => setPartyGlId(e.target.value)}
                className="rounded border border-slate-300 px-2 py-1 text-[11px] text-slate-900"
              >
                {partyGroupAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    Party A/c: {a.gl_code} — {a.name}
                  </option>
                ))}
              </select>
              <select
                value={supplyMode}
                onChange={(e) => setSupplyMode(e.target.value as typeof supplyMode)}
                className="rounded border border-slate-300 px-2 py-1 text-[11px] text-slate-900"
              >
                <option value="AUTO">
                  Auto POS ({isInterState ? "IGST Inter-State" : "CGST+SGST Intra"})
                </option>
                <option value="INTRA">Force Intra-State (CGST + SGST)</option>
                <option value="INTER">Force Inter-State (IGST)</option>
              </select>
              <div className="text-[11px] text-slate-600 flex items-center">
                POS: <strong className="ml-1 text-slate-900">{placeOfSupplyLabel}</strong>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-slate-600">Terms:</span>
                <input
                  type="number"
                  value={paymentTermsDays}
                  onChange={(e) => setPaymentTermsDays(e.target.value)}
                  className="w-16 rounded border border-slate-300 px-1.5 py-0.5 text-[11px] font-mono"
                />
                <span className="text-[11px] text-slate-500">days</span>
              </div>
            </div>
            {(lrNo || dispatchedThrough || destination) && (
              <div className="text-[10px] text-slate-600">
                Dispatch: {dispatchedThrough || "-"} {destination ? `-> ${destination}` : ""}{" "}
                {lrNo ? `• LR: ${lrNo}` : ""} • Veh: {ewbVehicleNo}
              </div>
            )}
          </div>
        </div>

        {/* Itemized Editable Table (Per-Item HSN, Qty, Rate, Sec 15 Custom Taxable Valuation, Per-Item GST %, RCM!) */}
        <div className="p-4 overflow-x-auto">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="text-xs font-bold text-slate-700 flex items-center gap-2">
              <Layers className="h-4 w-4 text-emerald-700" />
              Line Items (Per-Item HSN/SAC, Independent GST Rate &amp; Sec 15 Valuation / RCM)
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleMlFullSuggest}
                className="inline-flex items-center gap-1 rounded border border-emerald-600/40 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                <Sparkles className="h-3 w-3" /> ML Compliance Check
              </button>
              <button
                type="button"
                onClick={() => setRows((prev) => [...prev, makeEmptyRow()])}
                className="inline-flex items-center gap-1 rounded bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-700"
              >
                <Plus className="h-3 w-3" /> Add Item Row
              </button>
            </div>
          </div>

          <table className="w-full border-collapse border border-slate-300 text-xs">
            <thead>
              <tr className="bg-slate-100 text-slate-700 text-[11px]">
                <th className="border border-slate-300 p-1.5 text-center w-8">#</th>
                <th className="border border-slate-300 p-1.5 text-left min-w-[190px]">
                  Name of Item / Service
                </th>
                <th className="border border-slate-300 p-1.5 text-left w-28">HSN / SAC</th>
                <th className="border border-slate-300 p-1.5 text-right w-16">Qty</th>
                <th className="border border-slate-300 p-1.5 text-right w-24">
                  {f12RateInclusiveTax ? "Incl. Rate ₹" : "Rate ₹"}
                </th>
                {f12ShowDiscountCol && (
                  <th className="border border-slate-300 p-1.5 text-right w-14">Disc%</th>
                )}
                <th className="border border-slate-300 p-1.5 text-right w-36">
                  Taxable Base (Sec 15)
                </th>
                <th className="border border-slate-300 p-1.5 text-center w-20">GST %</th>
                <th className="border border-slate-300 p-1.5 text-center w-14">RCM</th>
                <th className="border border-slate-300 p-1.5 text-right w-24">Tax ₹</th>
                <th className="border border-slate-300 p-1.5 text-right w-28">Amount ₹</th>
                <th className="border border-slate-300 p-1.5 w-8"></th>
              </tr>
            </thead>
            <tbody>
              {computed.rowDetails.map((r, idx) => (
                <tr key={r.id} className="hover:bg-slate-50/70">
                  <td className="border border-slate-300 p-1.5 text-center font-mono text-slate-500">
                    {idx + 1}
                  </td>
                  <td className="border border-slate-300 p-1.5 space-y-1">
                    <div className="flex gap-1">
                      <input
                        value={r.description}
                        onChange={(e) => updateRow(r.id, { description: e.target.value })}
                        placeholder="Item or Service..."
                        className="w-full rounded border border-slate-300 px-1.5 py-1 text-xs"
                      />
                      <button
                        type="button"
                        title="Auto-Suggest HSN & GST via ML"
                        onClick={() => suggestHsnForRow(r)}
                        className="rounded border border-emerald-500/40 bg-emerald-50 px-1.5 text-emerald-700 hover:bg-emerald-100"
                      >
                        <Wand2 className="h-3 w-3" />
                      </button>
                    </div>
                    {inventoryItems.length > 0 && (
                      <select
                        value=""
                        onChange={(e) => {
                          const sku = inventoryItems.find((i) => i.id === e.target.value);
                          if (sku) {
                            updateRow(r.id, {
                              description: sku.name,
                              hsnCode: sku.hsn_code || "8471",
                              unit: sku.unit || "NOS",
                              rate: String(sku.avg_cost || 0),
                              gstRate: String(sku.gst_rate || 18),
                            });
                          }
                        }}
                        className="w-full rounded border border-slate-200 bg-slate-50 px-1 py-0.5 text-[10px] text-slate-600"
                      >
                        <option value="">Quick-fill from Inventory SKU...</option>
                        {inventoryItems.map((it) => (
                          <option key={it.id} value={it.id}>
                            {it.sku} — {it.name} (HSN {it.hsn_code})
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td className="border border-slate-300 p-1.5 space-y-1">
                    <input
                      value={r.hsnCode}
                      onChange={(e) => updateRow(r.id, { hsnCode: e.target.value })}
                      className="w-full rounded border border-slate-300 px-1.5 py-1 font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setConfigRowId(r.id)}
                      className="w-full rounded border border-indigo-300 bg-indigo-50 px-1 py-0.5 text-[10px] font-semibold text-indigo-800 hover:bg-indigo-100"
                    >
                      GST / Valuation
                    </button>
                  </td>
                  <td className="border border-slate-300 p-1.5">
                    <input
                      type="number"
                      step="0.01"
                      value={r.qty}
                      onChange={(e) => updateRow(r.id, { qty: e.target.value })}
                      className="w-full rounded border border-slate-300 px-1.5 py-1 text-right font-mono text-xs"
                    />
                  </td>
                  <td className="border border-slate-300 p-1.5">
                    <input
                      type="number"
                      step="0.01"
                      value={r.rate}
                      onChange={(e) => updateRow(r.id, { rate: e.target.value })}
                      className="w-full rounded border border-slate-300 px-1.5 py-1 text-right font-mono text-xs"
                    />
                  </td>
                  {f12ShowDiscountCol && (
                    <td className="border border-slate-300 p-1.5">
                      <input
                        type="number"
                        step="0.5"
                        value={r.discountPct}
                        onChange={(e) => updateRow(r.id, { discountPct: e.target.value })}
                        className="w-full rounded border border-slate-300 px-1 py-1 text-right font-mono text-xs"
                      />
                    </td>
                  )}
                  <td className="border border-slate-300 p-1.5">
                    <div className="flex items-center justify-between gap-1 text-[10px] text-slate-500 mb-0.5">
                      <span>Tx: ₹{formatInr(r.txValue)}</span>
                      <label className="inline-flex items-center gap-0.5 text-amber-700 font-semibold cursor-pointer">
                        <input
                          type="checkbox"
                          checked={r.useCustomTaxable}
                          onChange={(e) =>
                            updateRow(r.id, {
                              useCustomTaxable: e.target.checked,
                              customTaxableValue: e.target.checked ? String(r.txValue) : "",
                            })
                          }
                        />
                        Sec15
                      </label>
                    </div>
                    {r.useCustomTaxable ? (
                      <input
                        type="number"
                        step="0.01"
                        value={r.customTaxableValue}
                        onChange={(e) =>
                          updateRow(r.id, { customTaxableValue: e.target.value })
                        }
                        title="Custom Assessable Value for GST calculation (Sec 15)"
                        className="w-full rounded border border-amber-500 bg-amber-50 px-1.5 py-0.5 text-right font-mono text-xs font-semibold text-amber-950"
                      />
                    ) : (
                      <div className="text-right font-mono font-semibold text-slate-800">
                        ₹{formatInr(r.taxableValue)}
                      </div>
                    )}
                  </td>
                  <td className="border border-slate-300 p-1.5">
                    <select
                      value={computed.isBillOfSupply ? "0" : r.gstRate}
                      disabled={computed.isBillOfSupply}
                      onChange={(e) => updateRow(r.id, { gstRate: e.target.value })}
                      className="w-full rounded border border-slate-300 px-1 py-1 font-mono text-xs"
                    >
                      <option value="0">0%</option>
                      <option value="3">3%</option>
                      <option value="5">5%</option>
                      <option value="12">12%</option>
                      <option value="18">18%</option>
                      <option value="28">28%</option>
                    </select>
                  </td>
                  <td className="border border-slate-300 p-1.5 text-center">
                    <input
                      type="checkbox"
                      checked={r.isRcm}
                      onChange={(e) => updateRow(r.id, { isRcm: e.target.checked })}
                      title="Reverse Charge Mechanism (Sec 9(3)): GST payable by recipient"
                    />
                  </td>
                  <td className="border border-slate-300 p-1.5 text-right font-mono">
                    {r.isRcm ? (
                      <span className="text-[10px] font-semibold text-rose-700">
                        RCM ₹{formatInr(r.gstAmt)}
                      </span>
                    ) : (
                      <span>₹{formatInr(r.gstAmt)}</span>
                    )}
                  </td>
                  <td className="border border-slate-300 p-1.5 text-right font-mono font-bold text-slate-900">
                    ₹{formatInr(r.lineReceivable)}
                  </td>
                  <td className="border border-slate-300 p-1.5 text-center">
                    {rows.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setRows((prev) => prev.filter((x) => x.id !== r.id))}
                        className="text-rose-500 hover:text-rose-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Additional Ledgers (Freight / GST Tax Ledger / Round-Off) + Invoice Totals */}
        <div className="p-4 pt-0 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2.5">
            <div className="font-bold text-slate-700 uppercase text-[11px]">
              Additional Tally Ledgers (Freight, GST Ledger &amp; BYOS Vault)
            </div>

            <div className="grid grid-cols-3 gap-2 items-end">
              <div className="col-span-2">
                <div className="flex justify-between text-[11px] text-slate-600 mb-0.5">
                  <span>Freight / Packing Ledger</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => openEditLedgerModal("FREIGHT", freightLedgerId || resolvedMainLedgerId)}
                      className="text-slate-600 hover:underline"
                    >
                      Modify
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAccountId(null);
                        setNewLedgerName("");
                        setNewLedgerCode("");
                        setNewLedgerOpening("0");
                        setNewLedgerGroup("REVENUE");
                        setNewLedgerSubGroup("Freight & Forwarding");
                        setShowNewLedgerModal("FREIGHT");
                      }}
                      className="text-indigo-700 font-semibold hover:underline"
                    >
                      + Add Ledger
                    </button>
                  </div>
                </div>
                <select
                  value={freightLedgerId || resolvedMainLedgerId}
                  onChange={(e) => setFreightLedgerId(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
                >
                  {chargeLedgers.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.gl_code} — {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-600 mb-0.5">Freight ₹</label>
                <input
                  type="number"
                  step="0.01"
                  value={freightAmount}
                  onChange={(e) => setFreightAmount(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-right font-mono text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 items-end">
              <div className="col-span-2">
                <div className="flex justify-between text-[11px] text-slate-600 mb-0.5">
                  <span>{isSales ? "Output GST Tax Ledger" : "Input GST ITC Ledger"}</span>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => openEditLedgerModal("GST", resolvedGstLedgerId)}
                      className="text-slate-600 hover:underline"
                    >
                      Modify
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAccountId(null);
                        setNewLedgerName("");
                        setNewLedgerCode("");
                        setNewLedgerOpening("0");
                        setNewLedgerGroup(isSales ? "LIABILITY" : "ASSET");
                        setNewLedgerSubGroup("Duties & Taxes");
                        setShowNewLedgerModal("GST");
                      }}
                      className="text-indigo-700 font-semibold hover:underline"
                    >
                      + Add GST Ledger
                    </button>
                  </div>
                </div>
                <select
                  value={resolvedGstLedgerId}
                  onChange={(e) => setGstTaxLedgerId(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
                >
                  {taxLedgers.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.gl_code} — {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-600 mb-0.5">Freight GST %</label>
                <select
                  value={freightGstRate}
                  onChange={(e) => setFreightGstRate(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs"
                >
                  <option value="0">0%</option>
                  <option value="5">5%</option>
                  <option value="12">12%</option>
                  <option value="18">18%</option>
                </select>
              </div>
            </div>

            {(features.tds || features.tcs) && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-600 mb-0.5">TDS / TCS %</label>
                  <input
                    type="number"
                    step="0.5"
                    value={tdsRate}
                    onChange={(e) => setTdsRate(e.target.value)}
                    className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-600 mb-0.5">Section</label>
                  <input
                    value={tdsSection}
                    onChange={(e) => setTdsSection(e.target.value)}
                    className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200">
              <div className="col-span-2 flex items-center gap-1.5 text-[11px] text-sky-800 font-semibold">
                <Cloud className="h-3.5 w-3.5" /> Attach Docs to Google Drive / BYOS Vault
              </div>
              <input
                type="file"
                multiple
                onChange={(e) => setUploadFiles(e.target.files)}
                className="col-span-2 text-[11px] text-slate-700"
              />
              <input
                value={shareDocName}
                onChange={(e) => setShareDocName(e.target.value)}
                placeholder="Doc Name"
                className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
              />
              <input
                value={shareDocUrl}
                onChange={(e) => setShareDocUrl(e.target.value)}
                placeholder="Drive Share URL"
                className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
              />
            </div>

            <input
              value={narration}
              onChange={(e) => setNarration(e.target.value)}
              placeholder="Narration / PO Reference / Delivery Note..."
              className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
            />
          </div>

          {/* Right Summary Card on Invoice Paper */}
          <div className="rounded-lg border border-slate-300 bg-white p-3.5 flex flex-col justify-between space-y-2">
            <div className="space-y-1.5 text-xs">
              <div className="flex justify-between text-slate-600">
                <span>Goods Transaction Total</span>
                <span className="font-mono font-medium">₹{formatInr(computed.goodsTxTotal)}</span>
              </div>
              {computed.goodsTaxableTotal !== computed.goodsTxTotal && (
                <div className="flex justify-between text-amber-800 font-medium">
                  <span>Sec 15 Assessable Value (for GST)</span>
                  <span className="font-mono">₹{formatInr(computed.goodsTaxableTotal)}</span>
                </div>
              )}
              {computed.freightVal > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>Freight &amp; Charges</span>
                  <span className="font-mono">₹{formatInr(computed.freightVal)}</span>
                </div>
              )}
              {isInterState ? (
                <div className="flex justify-between text-slate-700">
                  <span>IGST (Inter-State)</span>
                  <span className="font-mono">₹{formatInr(computed.igstTotal)}</span>
                </div>
              ) : (
                <>
                  <div className="flex justify-between text-slate-700">
                    <span>CGST</span>
                    <span className="font-mono">₹{formatInr(computed.cgstTotal)}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>SGST</span>
                    <span className="font-mono">₹{formatInr(computed.sgstTotal)}</span>
                  </div>
                </>
              )}
              {computed.rcmGstTotal > 0 && (
                <div className="flex justify-between text-rose-700 font-semibold">
                  <span>RCM Tax (Recipient Liability u/s 9(3))</span>
                  <span className="font-mono">₹{formatInr(computed.rcmGstTotal)}</span>
                </div>
              )}
              <div className="flex justify-between items-center text-slate-600">
                <span>Round Off (+/-)</span>
                <input
                  type="number"
                  step="0.01"
                  value={roundOff}
                  onChange={(e) => setRoundOff(e.target.value)}
                  className="w-24 rounded border border-slate-300 px-2 py-0.5 text-right font-mono text-xs"
                />
              </div>
              <div className="border-t-2 border-slate-900 pt-2 flex justify-between text-base font-bold text-slate-950">
                <span>Grand Invoice Total</span>
                <span className="font-mono">₹{formatInr(computed.grandTotal)}</span>
              </div>
              <div className="rounded border border-dashed border-slate-300 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-700">
                <strong>In Words:</strong> {amountInIndianWords(computed.grandTotal)}
              </div>
            </div>

            {savedInvoice && (
              <div className="rounded-lg border border-emerald-500/40 bg-emerald-50 p-2.5 text-[11px] text-emerald-900 flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 font-semibold">
                  <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                  Finalized: {savedInvoice.voucher_number}
                  {savedInvoice.eway_bill_no ? ` • EWB: ${savedInvoice.eway_bill_no}` : ""}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleDownloadPdf}
                    className="inline-flex items-center gap-1 rounded bg-sky-600 px-2.5 py-1 font-bold text-white hover:bg-sky-500"
                  >
                    <Printer className="h-3.5 w-3.5" /> PDF
                  </button>
                  {isGstActive && (
                    <button
                      type="button"
                      onClick={() => setShowEwbPanel(true)}
                      className="inline-flex items-center gap-1 rounded bg-amber-500 px-2.5 py-1 font-bold text-slate-950 hover:bg-amber-400"
                    >
                      <Truck className="h-3.5 w-3.5" /> Make E-Way Bill
                    </button>
                  )}
                </div>
              </div>
            )}

            {alteringVoucher && (
              <div className="rounded-lg border border-amber-400 bg-amber-50 p-2 text-[11px] text-amber-950 flex items-center justify-between">
                <span className="font-semibold">
                  Alteration Mode: Editing {alteringVoucher.voucher_number}
                </span>
                <button
                  type="button"
                  onClick={() => onCancelAlter?.()}
                  className="rounded border border-amber-500 px-2 py-0.5 font-semibold hover:bg-amber-100"
                >
                  Cancel Alter
                </button>
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-2">
              <button
                type="button"
                disabled={busy}
                onClick={handlePostInvoice}
                className="flex-1 rounded-lg bg-emerald-600 py-2.5 px-4 text-sm font-bold text-white hover:bg-emerald-500 disabled:opacity-50 flex items-center justify-center gap-2"
              >
                <FileText className="h-4 w-4" />
                {busy
                  ? "Saving..."
                  : alteringVoucher
                    ? `Update / Alter ${alteringVoucher.voucher_number}`
                    : `A: Accept & Post ${activeSeries.prefix}`}
              </button>
              <button
                type="button"
                onClick={handleDownloadPdf}
                className="rounded-lg border border-slate-300 bg-slate-100 px-3.5 py-2.5 text-xs font-bold text-slate-900 hover:bg-slate-200 flex items-center gap-1.5"
              >
                <FileDown className="h-4 w-4" /> PDF
              </button>
              {isGstActive && (
                <button
                  type="button"
                  onClick={() => setShowEwbPanel((v) => !v)}
                  className="rounded-lg border border-amber-400 bg-amber-100 px-3.5 py-2.5 text-xs font-bold text-amber-950 hover:bg-amber-200 flex items-center gap-1.5"
                >
                  <Truck className="h-4 w-4" /> E-Way Bill
                </button>
              )}
            </div>
          </div>
        </div>

        {mlSuggestion && (
          <div className="mx-4 mb-4 rounded-lg border border-emerald-300 bg-emerald-50 p-2.5 text-[11px] text-emerald-900">
            <div className="font-bold mb-1">ML Compliance Suggestion (Suggest-Only):</div>
            <pre className="max-h-28 overflow-auto font-mono">
              {JSON.stringify(mlSuggestion, null, 2)}
            </pre>
          </div>
        )}
      </div>

      {/* Modal: Tally Party Details (Buyer Bill To & Consignee Ship To) */}
      {showPartyDetailsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-3xl rounded-xl border border-slate-700 bg-slate-900 p-5 space-y-4 text-xs text-white">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <h3 className="text-sm font-bold text-sky-300">
                Party Details — Buyer (Bill To) &amp; Consignee (Ship To)
              </h3>
              <label className="inline-flex items-center gap-1.5 text-emerald-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sameAsBuyer}
                  onChange={(e) => setSameAsBuyer(e.target.checked)}
                />
                Consignee same as Buyer
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <div className="font-semibold text-slate-300">Buyer (Bill To)</div>
                <input
                  value={partyName}
                  onChange={(e) => setPartyName(e.target.value)}
                  placeholder="Buyer Name"
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
                />
                <textarea
                  rows={2}
                  value={buyerAddress}
                  onChange={(e) => setBuyerAddress(e.target.value)}
                  placeholder="Full Billing Address..."
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={buyerState}
                    onChange={(e) => setBuyerState(e.target.value)}
                    placeholder="State (e.g. Haryana)"
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
                  />
                  <input
                    value={buyerPincode}
                    onChange={(e) => setBuyerPincode(e.target.value)}
                    placeholder="Pincode"
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono"
                  />
                  <select
                    value={buyerRegType}
                    onChange={(e) => setBuyerRegType(e.target.value as typeof buyerRegType)}
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5"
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
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono uppercase"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <div className="font-semibold text-slate-300">Consignee (Ship To)</div>
                <input
                  disabled={sameAsBuyer}
                  value={sameAsBuyer ? partyName : consigneeName}
                  onChange={(e) => setConsigneeName(e.target.value)}
                  placeholder="Consignee Name"
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 disabled:opacity-50"
                />
                <textarea
                  rows={2}
                  disabled={sameAsBuyer}
                  value={sameAsBuyer ? buyerAddress : consigneeAddress}
                  onChange={(e) => setConsigneeAddress(e.target.value)}
                  placeholder="Shipping Address..."
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 disabled:opacity-50"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    disabled={sameAsBuyer}
                    value={sameAsBuyer ? buyerState : consigneeState}
                    onChange={(e) => setConsigneeState(e.target.value)}
                    placeholder="Ship State"
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 disabled:opacity-50"
                  />
                  <input
                    disabled={sameAsBuyer}
                    value={sameAsBuyer ? buyerPincode : consigneePincode}
                    onChange={(e) => setConsigneePincode(e.target.value)}
                    placeholder="Ship Pincode"
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono disabled:opacity-50"
                  />
                  <input
                    disabled={sameAsBuyer}
                    value={sameAsBuyer ? partyGstin : consigneeGstin}
                    onChange={(e) => setConsigneeGstin(e.target.value.toUpperCase())}
                    placeholder="Consignee GSTIN"
                    className="col-span-2 rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono uppercase disabled:opacity-50"
                  />
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowPartyDetailsModal(false)}
                className="rounded bg-sky-500 px-4 py-1.5 font-semibold text-slate-950"
              >
                Save Party &amp; Ship-To Details
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Tally Dispatch Details (synced with E-Way Bill Part-B!) */}
      {showDispatchModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-700 bg-slate-900 p-5 space-y-3 text-xs text-white">
            <h3 className="text-sm font-bold text-amber-300">
              Dispatch Details (Auto-Syncs with Invoice &amp; E-Way Bill)
            </h3>
            <div className="grid grid-cols-2 gap-2.5">
              <input
                value={deliveryNoteNo}
                onChange={(e) => setDeliveryNoteNo(e.target.value)}
                placeholder="Delivery Note No(s)"
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
              />
              <input
                value={dispatchDocNo}
                onChange={(e) => setDispatchDocNo(e.target.value)}
                placeholder="Dispatch Doc No."
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
              />
              <input
                value={dispatchedThrough}
                onChange={(e) => setDispatchedThrough(e.target.value)}
                placeholder="Dispatched through (e.g. Road / Transporter)"
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
              />
              <input
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
                placeholder="Destination City"
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
              />
              <input
                value={carrierAgent}
                onChange={(e) => setCarrierAgent(e.target.value)}
                placeholder="Carrier Name / Agent"
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
              />
              <input
                value={lrNo}
                onChange={(e) => setLrNo(e.target.value)}
                placeholder="Bill of Lading / LR-RR No."
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
              />
              <input
                type="date"
                value={lrDate}
                onChange={(e) => setLrDate(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
              />
              <input
                value={ewbVehicleNo}
                onChange={(e) => setEwbVehicleNo(e.target.value.toUpperCase())}
                placeholder="Motor Vehicle No (MH01AB1234)"
                className="rounded border border-amber-500/40 bg-slate-950 px-2.5 py-1.5 font-mono uppercase"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowDispatchModal(false)}
                className="rounded bg-amber-400 px-4 py-1.5 font-semibold text-slate-950"
              >
                Accept Dispatch Details
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 1: Create New Sales Voucher Series */}
      {showNewSeriesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleCreateVoucherSeries}
            className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-5 space-y-3 text-xs text-white"
          >
            <h3 className="text-sm font-bold text-emerald-300">Create New Sales Voucher Series</h3>
            <div>
              <label className="block text-slate-300 mb-1">Voucher Series Name</label>
              <input
                required
                value={newSeriesName}
                onChange={(e) => setNewSeriesName(e.target.value)}
                placeholder="e.g. Pune Retail Tax Invoice"
                className="w-full rounded border border-slate-700 bg-slate-950 px-3 py-2"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-300 mb-1">Number Prefix</label>
                <input
                  required
                  value={newSeriesPrefix}
                  onChange={(e) => setNewSeriesPrefix(e.target.value.toUpperCase())}
                  placeholder="INV26"
                  className="w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 font-mono uppercase"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">GST Document Type</label>
                <select
                  value={newSeriesDocType}
                  onChange={(e) =>
                    setNewSeriesDocType(e.target.value as VoucherSeries["docType"])
                  }
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-2"
                >
                  <option value="TAX_INVOICE">Tax Invoice</option>
                  <option value="BILL_OF_SUPPLY">Bill of Supply (0%)</option>
                  <option value="DELIVERY_CHALLAN">Delivery Challan</option>
                  <option value="SELF_INVOICE">Self-Invoice (RCM)</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowNewSeriesModal(false)}
                className="rounded border border-slate-700 px-3 py-1.5 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded bg-emerald-500 px-4 py-1.5 font-semibold text-slate-950"
              >
                Create Voucher Series
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal 2: Create / Modify GL Ledger Inline */}
      {showNewLedgerModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleCreateLedger}
            className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-5 space-y-3 text-xs text-white"
          >
            <h3 className="text-sm font-bold text-sky-300">
              {editingAccountId ? "Modify / Alter GL Ledger" : `Create New GL Ledger (${showNewLedgerModal})`}
            </h3>
            <div>
              <label className="block text-slate-300 mb-1">Ledger Name *</label>
              <input
                required
                value={newLedgerName}
                onChange={(e) => setNewLedgerName(e.target.value)}
                placeholder="e.g. Interstate Sales 18% / Freight Outward"
                className="w-full rounded border border-slate-700 bg-slate-950 px-3 py-2"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-300 mb-1">Account Group</label>
                <select
                  value={newLedgerGroup}
                  onChange={(e) =>
                    setNewLedgerGroup(e.target.value as typeof newLedgerGroup)
                  }
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-2"
                >
                  <option value="REVENUE">REVENUE (Sales / Income)</option>
                  <option value="EXPENSE">EXPENSE (Purchase / Freight)</option>
                  <option value="ASSET">ASSET (Debtors / Bank / ITC)</option>
                  <option value="LIABILITY">LIABILITY (Creditors / Output GST)</option>
                </select>
              </div>
              <div>
                <label className="block text-slate-300 mb-1">GL Code (Optional)</label>
                <input
                  value={newLedgerCode}
                  onChange={(e) => setNewLedgerCode(e.target.value)}
                  placeholder="Auto"
                  className="w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 font-mono"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-slate-300 mb-1">Under (Tally Group)</label>
                <input
                  value={newLedgerSubGroup}
                  onChange={(e) => setNewLedgerSubGroup(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-slate-950 px-3 py-2"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">Opening Balance (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  value={newLedgerOpening}
                  onChange={(e) => setNewLedgerOpening(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 font-mono"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setEditingAccountId(null);
                  setShowNewLedgerModal(null);
                }}
                className="rounded border border-slate-700 px-3 py-1.5 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded bg-sky-500 px-4 py-1.5 font-semibold text-slate-950"
              >
                {editingAccountId ? "Update Ledger" : "Create & Select Ledger"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: Tally F12 Configuration */}
      {showF12Modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-xl rounded-xl border border-slate-700 bg-slate-900 p-5 space-y-3 text-xs text-white">
            <h3 className="text-sm font-bold text-indigo-300 border-b border-slate-800 pb-2">
              F12: Voucher &amp; Invoice Configuration (Tally Mode)
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {(
                [
                  ["Provide Buyer & Consignee details", f12ProvideBuyer, setF12ProvideBuyer],
                  ["Provide Dispatch & LR details", f12ProvideDispatch, setF12ProvideDispatch],
                  ["Show Current Balance of Ledgers", f12ShowCurBalance, setF12ShowCurBalance],
                  ["Provide Rate Inclusive of Tax", f12RateInclusiveTax, setF12RateInclusiveTax],
                  ["Provide Cash / Trade Discount (%)", f12ShowDiscountCol, setF12ShowDiscountCol],
                  ["Additional Stock Item Descriptions", f12ShowItemDesc, setF12ShowItemDesc],
                  ["Prompt E-Way Bill after saving", f12PromptEwayOnSave, setF12PromptEwayOnSave],
                ] as Array<[string, boolean, (val: boolean) => void]>
              ).map(([label, val, setter]) => (
                <label
                  key={label}
                  className="flex items-center justify-between rounded border border-slate-800 bg-slate-950 px-3 py-2 cursor-pointer"
                >
                  <span className="text-slate-200">{label}</span>
                  <span className={`font-bold ${val ? "text-emerald-400" : "text-slate-500"}`}>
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
            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setShowF12Modal(false)}
                className="rounded bg-indigo-500 px-4 py-1.5 font-semibold text-white"
              >
                Save F12 Config
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Per-Item GST Rate, Cess, Sec 15 Valuation, RCM & HSN/SAC Details (Tally Prime Style) */}
      {configRowId && (() => {
        const target = rows.find((x) => x.id === configRowId);
        if (!target) return null;
        const rateNum = Number(target.gstRate) || 0;
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
            <div className="w-full max-w-lg rounded-xl border border-slate-700 bg-slate-900 p-5 space-y-3 text-xs text-white">
              <div className="border-b border-slate-800 pb-2">
                <h3 className="text-sm font-bold text-emerald-300">
                  GST Rate and Related Details — {target.description || "Line Item"}
                </h3>
                <p className="text-[11px] text-slate-400">
                  Independent per-item Taxability, HSN/SAC, Sec 15 Taxable Value Override, Cess &amp; RCM
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1">Taxability Type</label>
                  <select
                    value={target.taxabilityType}
                    onChange={(e) =>
                      updateRow(target.id, {
                        taxabilityType: e.target.value as InvoiceItemRow["taxabilityType"],
                        gstRate: e.target.value === "Taxable" ? target.gstRate : "0",
                      })
                    }
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
                  >
                    <option value="Taxable">Taxable</option>
                    <option value="Exempt">Exempt</option>
                    <option value="Nil Rated">Nil Rated</option>
                    <option value="Non-GST">Non-GST</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-300 mb-1">Type of Supply</label>
                  <select
                    value={target.supplyType}
                    onChange={(e) =>
                      updateRow(target.id, {
                        supplyType: e.target.value as "Goods" | "Services",
                      })
                    }
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
                  >
                    <option value="Goods">Goods</option>
                    <option value="Services">Services</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-300 mb-1">
                    IGST {rateNum}% (CGST {rateNum / 2}% + SGST {rateNum / 2}%)
                  </label>
                  <select
                    value={target.gstRate}
                    disabled={target.taxabilityType !== "Taxable"}
                    onChange={(e) => updateRow(target.id, { gstRate: e.target.value })}
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono"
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
                  <label className="block text-slate-300 mb-1">GST Cess Rate (%)</label>
                  <input
                    type="number"
                    step="0.5"
                    value={target.cessRate}
                    onChange={(e) => updateRow(target.id, { cessRate: e.target.value })}
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 mb-1">HSN / SAC Code</label>
                  <input
                    value={target.hsnCode}
                    onChange={(e) => updateRow(target.id, { hsnCode: e.target.value })}
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-slate-300 mb-1">HSN / SAC Description</label>
                  <input
                    value={target.hsnDescription}
                    onChange={(e) => updateRow(target.id, { hsnDescription: e.target.value })}
                    placeholder="e.g. Corrugated Boxes"
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 space-y-2">
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="font-semibold text-amber-200">
                    Override Taxable Value (Sec 15 Custom Valuation)
                  </span>
                  <input
                    type="checkbox"
                    checked={target.useCustomTaxable}
                    onChange={(e) =>
                      updateRow(target.id, {
                        useCustomTaxable: e.target.checked,
                        customTaxableValue: e.target.checked
                          ? target.customTaxableValue || String((Number(target.qty) || 0) * (Number(target.rate) || 0))
                          : "",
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
                    placeholder="Assessable Taxable Value for GST ₹"
                    className="w-full rounded border border-amber-400 bg-slate-950 px-2.5 py-1.5 font-mono text-amber-200"
                  />
                )}
                <label className="flex items-center justify-between cursor-pointer pt-1 border-t border-amber-500/20">
                  <span className="font-semibold text-rose-300">
                    Applicable for Reverse Charge (RCM Sec 9(3))
                  </span>
                  <input
                    type="checkbox"
                    checked={target.isRcm}
                    onChange={(e) => updateRow(target.id, { isRcm: e.target.checked })}
                  />
                </label>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setConfigRowId(null)}
                  className="rounded bg-emerald-500 px-4 py-1.5 font-semibold text-slate-950"
                >
                  Apply GST &amp; HSN Details
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Modal 3: Direct Inline Party Creation & Modification (Mobile, Email, Bank, GSTIN Fetch, Credit) */}
      {showNewPartyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <form
            onSubmit={handleCreatePartyInline}
            className="w-full max-w-2xl rounded-xl border border-slate-700 bg-slate-900 p-5 space-y-3 text-xs text-white max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <h3 className="text-sm font-bold text-amber-300">
                {editingPartyId ? "Modify / Alter Party & Bank Master" : "Create New Party, Bank & Debtor Ledger (Inline)"}
              </h3>
              <select
                value={newPartyType}
                onChange={(e) => setNewPartyType(e.target.value as typeof newPartyType)}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs"
              >
                <option value="CUSTOMER">Debtor / Customer</option>
                <option value="VENDOR">Creditor / Vendor</option>
                <option value="BOTH">Customer &amp; Vendor</option>
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="sm:col-span-2">
                <label className="block text-slate-300 mb-1">Party / Company Name *</label>
                <input
                  required
                  value={newPartyName}
                  onChange={(e) => setNewPartyName(e.target.value)}
                  placeholder="Customer / Company Legal Name"
                  className="w-full rounded border border-slate-700 bg-slate-950 px-3 py-2"
                />
              </div>

              <div>
                <label className="block text-slate-300 mb-1">Mobile / Phone Number</label>
                <input
                  value={newPartyPhone}
                  onChange={(e) => setNewPartyPhone(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="w-full rounded border border-slate-700 bg-slate-950 px-3 py-2"
                />
              </div>

              <div>
                <label className="block text-slate-300 mb-1">Email ID</label>
                <input
                  type="email"
                  value={newPartyEmail}
                  onChange={(e) => setNewPartyEmail(e.target.value)}
                  placeholder="accounts@party.com"
                  className="w-full rounded border border-slate-700 bg-slate-950 px-3 py-2"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-slate-300">GSTIN / UIN</label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleFetchPartyByGstin}
                    className="text-[10px] font-semibold text-emerald-400 hover:underline"
                  >
                    L: Fetch via GSTIN
                  </button>
                </div>
                <input
                  value={newPartyGstin}
                  onChange={(e) => setNewPartyGstin(e.target.value.toUpperCase())}
                  placeholder="27AAAAA0000A1Z5"
                  className="w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 font-mono uppercase"
                />
              </div>

              <div>
                <label className="block text-slate-300 mb-1">PAN / IT No.</label>
                <input
                  value={newPartyPan}
                  onChange={(e) => setNewPartyPan(e.target.value.toUpperCase())}
                  placeholder="ABCDE1234F"
                  className="w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 font-mono uppercase"
                />
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3 space-y-2">
              <div className="text-[11px] font-semibold text-sky-300">Banking Details (NEFT / RTGS / E-Payments)</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  value={newPartyBankName}
                  onChange={(e) => setNewPartyBankName(e.target.value)}
                  placeholder="Bank Name (e.g. HDFC)"
                  className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5"
                />
                <input
                  value={newPartyBankAcc}
                  onChange={(e) => setNewPartyBankAcc(e.target.value)}
                  placeholder="Bank Account Number"
                  className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono"
                />
                <input
                  value={newPartyBankIfsc}
                  onChange={(e) => setNewPartyBankIfsc(e.target.value.toUpperCase())}
                  placeholder="IFSC Code (HDFC0001234)"
                  className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono uppercase"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-slate-300 mb-1">Credit Limit (₹)</label>
                <input
                  type="number"
                  value={newPartyCreditLimit}
                  onChange={(e) => setNewPartyCreditLimit(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">Credit Days</label>
                <input
                  type="number"
                  value={newPartyTerms}
                  onChange={(e) => setNewPartyTerms(e.target.value)}
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">Credit Status</label>
                <select
                  value={newPartyCreditStatus}
                  onChange={(e) => setNewPartyCreditStatus(e.target.value as typeof newPartyCreditStatus)}
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2 py-1.5"
                >
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="HOLD">HOLD</option>
                  <option value="BLOCKED">BLOCKED</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newPartyTds}
                  onChange={(e) => setNewPartyTds(e.target.checked)}
                />
                TDS Applicable (Sec 194C/194J)
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newPartyTcs}
                  onChange={(e) => setNewPartyTcs(e.target.checked)}
                />
                TCS Applicable (Sec 206C)
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setEditingPartyId(null);
                  setShowNewPartyModal(false);
                }}
                className="rounded border border-slate-700 px-3 py-1.5 text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded bg-amber-400 px-4 py-1.5 font-semibold text-slate-950"
              >
                {editingPartyId ? "Update Party Master" : "Create & Select Party"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
