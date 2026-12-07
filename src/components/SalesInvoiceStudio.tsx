"use client";

import { useMemo, useState } from "react";
import {
  Building2,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Eye,
  FileDown,
  Plus,
  Printer,
  Settings2,
  Sparkles,
  Trash2,
  Truck,
  UserPlus,
  Wand2,
  X,
} from "lucide-react";
import type { Entity, GlAccount, InventoryItem, PartyProfile, Voucher } from "@/db/schema";
import { parseEntityFeatures } from "@/lib/features";
import { downloadBeautifulInvoicePdf, type InvoiceFormatId } from "@/lib/invoice-pdf";

export type { InvoiceFormatId };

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
  supplyType: "Goods" | "Services" | "Capital Goods";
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

interface AdditionalLedgerRow {
  id: string;
  accountId: string;
  label: string;
  kind: "CHARGE" | "DISCOUNT";
  amount: string;
  gstRate: string;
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
  { id: "tax_inv", name: "Sales Invoice", prefix: "INV", docType: "TAX_INVOICE" },
  { id: "retail_cash", name: "Retail Cash Memo", prefix: "RET", docType: "TAX_INVOICE" },
  { id: "export_sez", name: "Export / Zero-Rated", prefix: "EXP", docType: "BILL_OF_SUPPLY" },
  { id: "delivery_chl", name: "Delivery Challan", prefix: "CHL", docType: "DELIVERY_CHALLAN" },
  { id: "self_rcm", name: "RCM Self-Invoice", prefix: "RCM", docType: "SELF_INVOICE" },
];

const DEFAULT_PURCHASE_SERIES: VoucherSeries[] = [
  { id: "pur_inv", name: "Purchase Bill", prefix: "PUR", docType: "TAX_INVOICE" },
  { id: "pur_rcm", name: "RCM Self-Invoice", prefix: "PRCM", docType: "SELF_INVOICE" },
  { id: "pur_bos", name: "Bill of Supply", prefix: "PBOS", docType: "BILL_OF_SUPPLY" },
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

function formatInr(n: number) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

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

function addDaysToIso(iso: string, days: number) {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  dt.setDate(dt.getDate() + days);
  return dt.toISOString().slice(0, 10);
}

function makeEmptyItemRow(): InvoiceItemRow {
  return {
    id: `row_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    description: "",
    godown: "Main Location",
    hsnCode: "8471",
    supplyType: "Goods",
    taxabilityType: "Taxable",
    qty: "1",
    unit: "pcs",
    rate: "0",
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
  const features = useMemo(() => parseEntityFeatures(currentEntity?.feature_flags), [currentEntity]);
  const isGstActive = Boolean(currentEntity?.is_gst_registered);

  // Format & Series
  const [invoiceFormat, setInvoiceFormat] = useState<InvoiceFormatId>("modern");
  const [customSeries, setCustomSeries] = useState<VoucherSeries[]>([]);
  const seriesOptions = useMemo(
    () => [...(isSales ? DEFAULT_SALES_SERIES : DEFAULT_PURCHASE_SERIES), ...customSeries],
    [isSales, customSeries]
  );
  const [selectedSeriesId, setSelectedSeriesId] = useState<string>(isSales ? "tax_inv" : "pur_inv");
  const activeSeries = useMemo(
    () => seriesOptions.find((s) => s.id === selectedSeriesId) ?? seriesOptions[0],
    [seriesOptions, selectedSeriesId]
  );

  // Header fields
  const [postingDate, setPostingDate] = useState(new Date().toISOString().slice(0, 10));
  const [paymentTermsDays, setPaymentTermsDays] = useState("30");
  const [referenceNo, setReferenceNo] = useState("");
  const [narration, setNarration] = useState("");
  const [termsText, setTermsText] = useState(
    "1. Goods once sold will not be taken back.\n2. Subject to local jurisdiction."
  );

  // Primary Revenue/Expense Ledger & Party GL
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

  const partyGroupAccounts = useMemo(() => {
    const preferredGroup = isSales ? "ASSET" : "LIABILITY";
    const matching = accounts.filter((a) => a.account_group === preferredGroup);
    return matching.length > 0 ? matching : accounts;
  }, [accounts, isSales]);
  const [partyGlId, setPartyGlId] = useState("");
  const resolvedPartyGlId =
    partyGroupAccounts.find((a) => a.id === partyGlId)?.id ??
    partyGroupAccounts[0]?.id ??
    accounts[0]?.id ??
    "";

  // Party selection
  const [partyQuery, setPartyQuery] = useState("");
  const [partyDropdownOpen, setPartyDropdownOpen] = useState(false);
  const [selectedPartyId, setSelectedPartyId] = useState<string>("");
  const [partyName, setPartyName] = useState("");
  const [partyPhone, setPartyPhone] = useState("");
  const [partyGstin, setPartyGstin] = useState("");
  const [partyPan, setPartyPan] = useState("");
  const [buyerAddress, setBuyerAddress] = useState("");
  const [buyerState, setBuyerState] = useState("Delhi");
  const [supplyMode, setSupplyMode] = useState<"AUTO" | "INTRA" | "INTER">("AUTO");
  const [showShipTo, setShowShipTo] = useState(false);
  const [consigneeName, setConsigneeName] = useState("");
  const [consigneeAddress, setConsigneeAddress] = useState("");
  const [consigneeGstin, setConsigneeGstin] = useState("");

  // Line Items
  const [rows, setRows] = useState<InvoiceItemRow[]>([
    {
      id: "row_1",
      description: "Enterprise Software & Support",
      godown: "Main Location",
      hsnCode: "998314",
      supplyType: "Services",
      taxabilityType: "Taxable",
      qty: "1",
      unit: "pcs",
      rate: "10000",
      discountPct: "0",
      useCustomTaxable: false,
      customTaxableValue: "",
      gstRate: "18",
      cessRate: "0",
      isRcm: false,
    },
  ]);
  const [activeItemPickerRowId, setActiveItemPickerRowId] = useState<string | null>(null);
  const [configRowId, setConfigRowId] = useState<string | null>(null);

  // Multi-Row Additional Ledgers (Charges & Discounts)
  const additionalEligibleLedgers = useMemo(
    () =>
      accounts.filter(
        (a) =>
          a.account_group === "REVENUE" ||
          a.account_group === "EXPENSE" ||
          a.account_group === "LIABILITY"
      ),
    [accounts]
  );
  const [additionalLedgers, setAdditionalLedgers] = useState<AdditionalLedgerRow[]>([]);
  const [autoRoundOff, setAutoRoundOff] = useState(true);
  const [manualRoundOff, setManualRoundOff] = useState("0");

  // Tax GL & TDS
  const taxLedgers = useMemo(
    () => accounts.filter((a) => a.account_group === "LIABILITY" || a.account_group === "ASSET"),
    [accounts]
  );
  const [gstTaxLedgerId, setGstTaxLedgerId] = useState("");
  const resolvedGstLedgerId =
    taxLedgers.find((a) => a.id === gstTaxLedgerId)?.id ??
    taxLedgers.find((a) => a.name.toLowerCase().includes("gst"))?.id ??
    taxLedgers[0]?.id ??
    resolvedMainLedgerId;
  const [tdsRate, setTdsRate] = useState("0");
  const [tdsSection, setTdsSection] = useState("194J");

  // Collapsible optional sections (Notes, Transport/EWB, Drive Upload)
  const [showTermsBox, setShowTermsBox] = useState(false);
  const [showTransportBox, setShowTransportBox] = useState(false);
  const [showDriveBox, setShowDriveBox] = useState(false);
  const [ewbVehicleNo, setEwbVehicleNo] = useState("");
  const [lrNo, setLrNo] = useState("");
  const [ewbDistanceKm, setEwbDistanceKm] = useState("25");
  const [ewbTransMode, setEwbTransMode] = useState<"1" | "2" | "3" | "4">("1");
  const [ewbResult, setEwbResult] = useState<string | null>(null);
  const [uploadFiles, setUploadFiles] = useState<FileList | null>(null);
  const [shareDocName, setShareDocName] = useState("");
  const [shareDocUrl, setShareDocUrl] = useState("");

  // Journal & Stock Transfer rows
  const [jvRows, setJvRows] = useState<JournalDrCrRow[]>([
    { id: "jv_1", side: "Dr", accountId: accounts[0]?.id ?? "", amount: "1000", refNote: "" },
    { id: "jv_2", side: "Cr", accountId: accounts[1]?.id ?? accounts[0]?.id ?? "", amount: "1000", refNote: "" },
  ]);
  const [sjSourceRows, setSjSourceRows] = useState<StockTransferRow[]>([
    { id: "sjs_1", itemId: "", itemName: "", godown: "Main Location", qty: "1", rate: "0", unit: "pcs" },
  ]);
  const [sjDestRows, setSjDestRows] = useState<StockTransferRow[]>([
    { id: "sjd_1", itemId: "", itemName: "", godown: "Main Location", qty: "1", rate: "0", unit: "pcs" },
  ]);

  // Modals: Preview Invoice, New Party, New Ledger, New Item, New Series
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [showNewSeriesModal, setShowNewSeriesModal] = useState(false);
  const [newSeriesName, setNewSeriesName] = useState("");
  const [newSeriesPrefix, setNewSeriesPrefix] = useState("INV");
  const [newSeriesDocType, setNewSeriesDocType] = useState<VoucherSeries["docType"]>("TAX_INVOICE");

  const [showNewLedgerModal, setShowNewLedgerModal] = useState<"MAIN" | "ADD_ROW" | "JV" | null>(null);
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [newLedgerName, setNewLedgerName] = useState("");
  const [newLedgerCode, setNewLedgerCode] = useState("");
  const [newLedgerGroup, setNewLedgerGroup] = useState<"ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE">("REVENUE");
  const [newLedgerSubGroup, setNewLedgerSubGroup] = useState("Direct Incomes / Sales");

  const [showNewPartyModal, setShowNewPartyModal] = useState(false);
  const [editingPartyId, setEditingPartyId] = useState<string | null>(null);
  const [newPartyName, setNewPartyName] = useState("");
  const [newPartyType, setNewPartyType] = useState<"CUSTOMER" | "VENDOR" | "BOTH">(isSales ? "CUSTOMER" : "VENDOR");
  const [newPartyPhone, setNewPartyPhone] = useState("");
  const [newPartyEmail, setNewPartyEmail] = useState("");
  const [newPartyGstin, setNewPartyGstin] = useState("");
  const [newPartyPan, setNewPartyPan] = useState("");
  const [newPartyBankName, setNewPartyBankName] = useState("");
  const [newPartyBankAcc, setNewPartyBankAcc] = useState("");
  const [newPartyBankIfsc, setNewPartyBankIfsc] = useState("");

  const [showNewStockItemModal, setShowNewStockItemModal] = useState(false);
  const [newItemSku, setNewItemSku] = useState("");
  const [newItemName, setNewItemName] = useState("");
  const [newItemHsn, setNewItemHsn] = useState("8471");
  const [newItemGstRate, setNewItemGstRate] = useState("18");
  const [newItemUnit, setNewItemUnit] = useState("pcs");
  const [newItemOpeningQty, setNewItemOpeningQty] = useState("0");
  const [newItemRate, setNewItemRate] = useState("0");

  const [busy, setBusy] = useState(false);
  const [loadedAlterId, setLoadedAlterId] = useState<string | null>(null);
  const [savedInvoice, setSavedInvoice] = useState<{
    id: string;
    voucher_number: string;
    eway_bill_no?: string;
  } | null>(null);

  // Load voucher when altering from Daybook / Sales list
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
      const revAccIds = new Set(
        accounts.filter((a) => a.account_group === (isSales ? "REVENUE" : "EXPENSE")).map((a) => a.id)
      );
      const itemLines = alteringLines.filter(
        (l) => revAccIds.has(l.account_id) && Number(isSales ? l.credit : l.debit) > 0
      );
      if (itemLines.length > 0) {
        setMainLedgerId(itemLines[0].account_id);
        setRows(
          itemLines.map((l, idx) => ({
            id: `alt_${idx}_${l.id}`,
            description: l.item_description || l.description || "Supply Item",
            godown: "Main Location",
            hsnCode: l.hsn_code || "8471",
            supplyType: "Goods",
            taxabilityType: Number(l.gst_rate) > 0 ? "Taxable" : "Exempt",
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

  const partyGlBalance = useMemo(() => {
    const row = trialBalance.find((t) => t.accountId === resolvedPartyGlId);
    return row ? row.netBalance : 0;
  }, [trialBalance, resolvedPartyGlId]);

  const filteredParties = useMemo(() => {
    const q = partyQuery.trim().toLowerCase();
    if (!q) return parties;
    return parties.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.phone || "").toLowerCase().includes(q) ||
        (p.gstin || "").toLowerCase().includes(q)
    );
  }, [parties, partyQuery]);

  const ownState = (currentEntity?.gstin ?? "").slice(0, 2);
  const partyStateCode = partyGstin.trim().slice(0, 2);
  const isInterState =
    supplyMode === "INTER"
      ? true
      : supplyMode === "INTRA"
        ? false
        : Boolean(ownState && partyStateCode && ownState !== partyStateCode);
  const placeOfSupplyLabel = partyStateCode
    ? `${partyStateCode} - ${GST_STATE_NAMES[partyStateCode] ?? buyerState}`
    : buyerState || GST_STATE_NAMES[ownState] || "Delhi";

  const computed = useMemo(() => {
    const isBillOfSupply = !isGstActive || activeSeries.docType === "BILL_OF_SUPPLY";

    const rowDetails = rows.map((r) => {
      const qty = Math.max(0, Number(r.qty) || 0);
      const rate = Math.max(0, Number(r.rate) || 0);
      const disc = Math.min(100, Math.max(0, Number(r.discountPct) || 0));
      const isRowExempt = isBillOfSupply || r.taxabilityType !== "Taxable";
      const gstPct = isRowExempt ? 0 : Math.max(0, Number(r.gstRate) || 0);
      const cessPct = isRowExempt ? 0 : Math.max(0, Number(r.cessRate) || 0);
      const txValue = Number((qty * rate * (1 - disc / 100)).toFixed(2));
      const taxableValue = r.useCustomTaxable ? Math.max(0, Number(r.customTaxableValue) || 0) : txValue;
      const gstOnlyAmt = Number(((taxableValue * gstPct) / 100).toFixed(2));
      const cessAmt = Number(((taxableValue * cessPct) / 100).toFixed(2));
      const gstAmt = Number((gstOnlyAmt + cessAmt).toFixed(2));
      const igstAmt = isInterState ? gstOnlyAmt : 0;
      const cgstAmt = isInterState ? 0 : Number((gstOnlyAmt / 2).toFixed(2));
      const sgstAmt = isInterState ? 0 : Number((gstOnlyAmt - cgstAmt).toFixed(2));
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
        lineTotal: Number((txValue + (r.isRcm ? 0 : gstAmt)).toFixed(2)),
      };
    });

    const addDetails = additionalLedgers.map((a) => {
      const amt = Math.max(0, Number(a.amount) || 0);
      const signedAmt = a.kind === "DISCOUNT" ? -amt : amt;
      const gstPct = isBillOfSupply ? 0 : Math.max(0, Number(a.gstRate) || 0);
      const taxAmt = Number(((signedAmt * gstPct) / 100).toFixed(2));
      return {
        ...a,
        amt,
        signedAmt,
        gstPct,
        taxAmt,
      };
    });

    const itemsSubtotal = Number(rowDetails.reduce((s, r) => s + r.txValue, 0).toFixed(2));
    const additionalChargesNet = Number(addDetails.reduce((s, a) => s + a.signedAmt, 0).toFixed(2));
    const additionalTaxNet = Number(addDetails.reduce((s, a) => s + a.taxAmt, 0).toFixed(2));
    const additionalChargesPositive = Number(
      addDetails.filter((a) => a.kind === "CHARGE").reduce((s, a) => s + a.amt, 0).toFixed(2)
    );
    const additionalDiscountsPositive = Number(
      addDetails.filter((a) => a.kind === "DISCOUNT").reduce((s, a) => s + a.amt, 0).toFixed(2)
    );

    const goodsTaxableTotal = Number(rowDetails.reduce((s, r) => s + r.taxableValue, 0).toFixed(2));
    const cgstTotal = Number(
      (
        rowDetails.filter((r) => !r.isRcm).reduce((s, r) => s + r.cgstAmt, 0) +
        (isInterState ? 0 : additionalTaxNet / 2)
      ).toFixed(2)
    );
    const sgstTotal = Number(
      (
        rowDetails.filter((r) => !r.isRcm).reduce((s, r) => s + r.sgstAmt, 0) +
        (isInterState ? 0 : additionalTaxNet / 2)
      ).toFixed(2)
    );
    const igstTotal = Number(
      (
        rowDetails.filter((r) => !r.isRcm).reduce((s, r) => s + r.igstAmt, 0) +
        (isInterState ? additionalTaxNet : 0)
      ).toFixed(2)
    );
    const cessTotal = Number(rowDetails.filter((r) => !r.isRcm).reduce((s, r) => s + r.cessAmt, 0).toFixed(2));
    const invoiceGstTotal = Number((cgstTotal + sgstTotal + igstTotal + cessTotal).toFixed(2));
    const rcmGstTotal = Number(rowDetails.filter((r) => r.isRcm).reduce((s, r) => s + r.gstAmt, 0).toFixed(2));
    const rawTotal = itemsSubtotal + additionalChargesNet + invoiceGstTotal;
    const roundVal = autoRoundOff
      ? Number((Math.round(rawTotal) - rawTotal).toFixed(2))
      : Number(manualRoundOff) || 0;
    const grandTotal = Number(Math.max(0, rawTotal + roundVal).toFixed(2));
    const tdsVal = Number((((itemsSubtotal + additionalChargesNet) * (Number(tdsRate) || 0)) / 100).toFixed(2));

    return {
      isBillOfSupply,
      rowDetails,
      addDetails,
      itemsSubtotal,
      additionalChargesNet,
      additionalChargesPositive,
      additionalDiscountsPositive,
      goodsTaxableTotal,
      cgstTotal,
      sgstTotal,
      igstTotal,
      cessTotal,
      invoiceGstTotal,
      rcmGstTotal,
      roundVal,
      grandTotal,
      tdsVal,
    };
  }, [
    isGstActive,
    activeSeries.docType,
    rows,
    additionalLedgers,
    isInterState,
    autoRoundOff,
    manualRoundOff,
    tdsRate,
  ]);

  const jvTotals = useMemo(() => {
    const dr = Number(jvRows.filter((r) => r.side === "Dr").reduce((s, r) => s + (Number(r.amount) || 0), 0).toFixed(2));
    const cr = Number(jvRows.filter((r) => r.side === "Cr").reduce((s, r) => s + (Number(r.amount) || 0), 0).toFixed(2));
    return { dr, cr, balanced: dr > 0 && Math.abs(dr - cr) < 0.01 };
  }, [jvRows]);

  const sjTotals = useMemo(() => {
    const sourceTotal = Number(sjSourceRows.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.rate) || 0), 0).toFixed(2));
    const destTotal = Number(sjDestRows.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.rate) || 0), 0).toFixed(2));
    return { sourceTotal, destTotal };
  }, [sjSourceRows, sjDestRows]);

  function updateRow(id: string, patch: Partial<InvoiceItemRow>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  function addAdditionalLedgerRow(kind: "CHARGE" | "DISCOUNT") {
    const defaultAcc =
      additionalEligibleLedgers.find((a) =>
        kind === "DISCOUNT"
          ? a.name.toLowerCase().includes("discount")
          : a.name.toLowerCase().includes("freight") || a.name.toLowerCase().includes("charge")
      ) ?? additionalEligibleLedgers[0];
    setAdditionalLedgers((prev) => [
      ...prev,
      {
        id: `add_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        accountId: defaultAcc?.id ?? resolvedMainLedgerId,
        label: kind === "DISCOUNT" ? "Additional Discount" : defaultAcc?.name ?? "Shipping / Packing Charges",
        kind,
        amount: "0",
        gstRate: isGstActive ? "18" : "0",
      },
    ]);
  }

  function selectExistingParty(p: PartyProfile) {
    setSelectedPartyId(p.id);
    setPartyName(p.name);
    setPartyQuery(p.name);
    setPartyPhone(p.phone || "");
    setPartyGstin(p.gstin || "");
    setPartyPan(p.pan || (p.gstin ? p.gstin.slice(2, 12) : ""));
    setPaymentTermsDays(String(p.payment_terms_days ?? 30));
    const matchedGl = accounts.find((a) => a.name.toLowerCase() === p.name.toLowerCase());
    if (matchedGl) setPartyGlId(matchedGl.id);
    setPartyDropdownOpen(false);
  }

  async function suggestHsnForRow(row: InvoiceItemRow) {
    if (!row.description.trim()) {
      onError("Enter Item Name first to auto-suggest HSN & GST rate.");
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const res = await fetch(`/api/gst/hsn-suggest?q=${encodeURIComponent(row.description.trim())}`);
      const json = await res.json();
      if (json.suggestion) {
        updateRow(row.id, {
          hsnCode: String(json.suggestion.hsnCode),
          gstRate: String(json.suggestion.gstRate),
        });
        onStatus(`Auto-suggested HSN ${json.suggestion.hsnCode} (${json.suggestion.gstRate}% GST)`);
      }
    } catch {
      onError("HSN lookup unavailable right now.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveLedgerInline(e: React.FormEvent) {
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
          glCode: newLedgerCode.trim() || undefined,
          accountGroup: newLedgerGroup,
          subGroup: newLedgerSubGroup.trim() || "Other",
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to save ledger");
      await onReloadWorkspace();
      if (showNewLedgerModal === "MAIN") setMainLedgerId(json.account.id);
      setEditingAccountId(null);
      setShowNewLedgerModal(null);
      setNewLedgerName("");
      setNewLedgerCode("");
      onStatus(`${isEdit ? "Updated" : "Created"} Ledger "${json.account.name}"!`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save ledger");
    } finally {
      setBusy(false);
    }
  }

  async function handleFetchPartyByGstin() {
    const clean = newPartyGstin.trim().toUpperCase();
    if (clean.length !== 15) {
      onError("Enter valid 15-character GSTIN.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/gst/lookup?gstin=${encodeURIComponent(clean)}`);
      const json = await res.json();
      if (json.legalName || json.tradeName) setNewPartyName(json.tradeName || json.legalName);
      setNewPartyPan(clean.slice(2, 12));
      onStatus(`Fetched GSTIN: ${json.tradeName || json.legalName || clean}`);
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
          createGlAccount: !isEdit,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Party save failed");
      await onReloadWorkspace();
      selectExistingParty(json.party);
      setEditingPartyId(null);
      setShowNewPartyModal(false);
      onStatus(`${isEdit ? "Updated" : "Created"} Party "${json.party.name}"!`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Party save failed");
    } finally {
      setBusy(false);
    }
  }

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
      if (activeItemPickerRowId) {
        updateRow(activeItemPickerRowId, {
          description: newItemName.trim(),
          hsnCode: newItemHsn.trim() || "8471",
          gstRate: String(Number(newItemGstRate) || 18),
          unit: newItemUnit.trim() || "pcs",
          rate: String(Number(newItemRate) || 0),
        });
      }
      setShowNewStockItemModal(false);
      setActiveItemPickerRowId(null);
      onStatus(`Created Stock Item "${newItemName.trim()}"!`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to create item");
    } finally {
      setBusy(false);
    }
  }

  async function postFilesToByos(voucherId: string) {
    if (!currentEntity) return;
    if (uploadFiles && uploadFiles.length > 0) {
      const fd = new FormData();
      fd.set("tenantId", tenantId);
      fd.set("entityId", currentEntity.id);
      fd.set("voucherId", voucherId);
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
          voucherId,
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
  }

  async function handlePostStockJournal() {
    if (!currentEntity) return;
    const validSrc = sjSourceRows.filter((r) => r.itemName.trim() && Number(r.qty) > 0);
    const validDst = sjDestRows.filter((r) => r.itemName.trim() && Number(r.qty) > 0);
    if (validSrc.length === 0 && validDst.length === 0) {
      onError("Enter at least one Consumed or Produced item row.");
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
              referenceNote: `Stock Transfer Out (${s.godown})`,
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
              referenceNote: `Stock Transfer In (${d.godown})`,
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
            narration: narration || "Stock Transfer / Material Conversion",
            partyName: "Stock Transfer",
            taxableAmount: amt,
            gstAmount: 0,
            tdsAmount: 0,
            lines: [
              { accountId: assetAcc, debit: amt, credit: 0, itemDescription: validDst[0]?.itemName || "Produced", description: "Destination Stock" },
              { accountId: expAcc, debit: 0, credit: amt, itemDescription: validSrc[0]?.itemName || "Consumed", description: "Source Consumption" },
            ],
          }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? "Failed to post Stock Transfer");
        setSavedInvoice({ id: json.voucher.id, voucher_number: json.voucher.voucher_number });
        onStatus(`Saved Stock Transfer ${json.voucher.voucher_number}!`);
      } else {
        onStatus("Saved Stock Transfer quantity adjustments!");
      }
      await onReloadWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Stock Transfer error");
    } finally {
      setBusy(false);
    }
  }

  async function handlePostJournal() {
    if (!currentEntity) return;
    if (!jvTotals.balanced) {
      onError(`Total Debit (₹${jvTotals.dr}) must equal Total Credit (₹${jvTotals.cr}).`);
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
        description: r.refNote || narration || "Journal Entry",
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
      onStatus(`${isAlter ? "Updated" : "Saved"} Journal Voucher ${json.voucher.voucher_number}!`);
      await onReloadWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Journal error");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveInvoice(resetAfter = false) {
    if (isJournal) {
      await handlePostJournal();
      return;
    }
    if (isStockJournal) {
      await handlePostStockJournal();
      return;
    }
    if (!currentEntity || !resolvedMainLedgerId || !resolvedPartyGlId) {
      onError("Please select a Business Entity and Ledgers first.");
      return;
    }
    if (computed.grandTotal <= 0) {
      onError("Invoice Total must be greater than ₹0.");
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

      // Party Receivable / Payable line
      lines.push({
        accountId: resolvedPartyGlId,
        debit: isSales ? computed.grandTotal : 0,
        credit: isSales ? 0 : computed.grandTotal,
        hsnCode: computed.rowDetails[0]?.hsnCode ?? "",
        gstRate: computed.rowDetails[0]?.gstPct ?? 0,
        isRcm: computed.rcmGstTotal > 0,
        itemDescription: partyName || activeSeries.name,
        description: `${activeSeries.name}: ${partyName || "Walk-in Party"}`,
      });

      // Item rows against primary Sales/Purchase ledger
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
          description: `${r.description || "Item"} (${r.qtyNum} ${r.unit} x ₹${r.rateNum})`,
        });
      }

      // Additional Ledger rows (Shipping, Packing, Installation, Discounts)
      for (const add of computed.addDetails) {
        if (add.amt <= 0) continue;
        const ledgerAccId = add.accountId || resolvedMainLedgerId;
        const isCreditOnSales = add.kind === "CHARGE";
        const creditAmt = isSales ? (isCreditOnSales ? add.amt : 0) : isCreditOnSales ? 0 : add.amt;
        const debitAmt = isSales ? (isCreditOnSales ? 0 : add.amt) : isCreditOnSales ? add.amt : 0;
        lines.push({
          accountId: ledgerAccId,
          debit: debitAmt,
          credit: creditAmt,
          hsnCode: "9965",
          gstRate: add.gstPct,
          isRcm: false,
          itemDescription: add.label,
          description: `Additional Ledger (${add.kind}): ${add.label}`,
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
          description: "Round Off",
        });
      }

      const isAlter = Boolean(alteringVoucher);
      const res = await fetch("/api/accounting/vouchers", {
        method: isAlter ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isAlter
            ? { voucherId: alteringVoucher!.id }
            : { voucherType, voucherPrefix: activeSeries.prefix, generateEwayBill: false }),
          tenantId,
          entityId: currentEntity.id,
          postingDate,
          paymentTermsDays: Number(paymentTermsDays) || 30,
          narration:
            narration ||
            `${activeSeries.name}${referenceNo ? ` | Ref: ${referenceNo}` : ""} — ${computed.rowDetails
              .map((r) => r.description)
              .filter(Boolean)
              .join(", ")}`,
          partyName: partyName || "Cash / Walk-in Customer",
          partyGstin: isGstActive ? partyGstin : "",
          partyPan,
          taxableAmount: computed.goodsTaxableTotal + computed.additionalChargesNet,
          gstAmount: computed.invoiceGstTotal,
          tdsAmount: computed.tdsVal,
          tdsSection,
          lines,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to save invoice");

      const createdVoucher = json.voucher as { id: string; voucher_number: string };
      await postFilesToByos(createdVoucher.id);

      if (isAlter) onCancelAlter?.();
      if (resetAfter) {
        setSavedInvoice(null);
        setRows([makeEmptyItemRow()]);
        setAdditionalLedgers([]);
        setNarration("");
        onStatus(`Saved ${createdVoucher.voucher_number}! Ready for next invoice.`);
      } else {
        setSavedInvoice({ id: createdVoucher.id, voucher_number: createdVoucher.voucher_number });
        onStatus(`Saved ${createdVoucher.voucher_number} (₹${formatInr(computed.grandTotal)})!`);
      }
      await onReloadWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save invoice");
    } finally {
      setBusy(false);
    }
  }

  function buildPdfPayload() {
    const dueDate = addDaysToIso(postingDate, Number(paymentTermsDays) || 30);
    const invNo =
      savedInvoice?.voucher_number ??
      lastPostedVoucher?.voucher_number ??
      `${activeSeries.prefix}-DRAFT`;
    return {
      format: invoiceFormat,
      docTitle: isGstActive ? (isSales ? "TAX INVOICE" : "PURCHASE BILL") : activeSeries.name,
      invoiceNumber: invNo,
      invoiceDate: postingDate,
      dueDate,
      sellerName: currentEntity?.name ?? "My Business",
      sellerCode: currentEntity?.company_code ?? "HQ",
      sellerGstin: currentEntity?.gstin,
      isGstActive,
      partyName: partyName || "Cash / Walk-in Customer",
      partyGstin,
      partyPhone,
      partyAddress: buyerAddress,
      partyState: buyerState,
      shipToName: showShipTo && consigneeName ? consigneeName : partyName || "Same as Buyer",
      shipToAddress: showShipTo && consigneeAddress ? consigneeAddress : buyerAddress,
      shipToGstin: showShipTo && consigneeGstin ? consigneeGstin : partyGstin,
      placeOfSupply: placeOfSupplyLabel,
      isInterState,
      items: computed.rowDetails.map((r) => ({
        name: r.description || "Item / Service",
        hsnCode: r.hsnCode,
        qty: r.qtyNum,
        unit: r.unit,
        rate: r.rateNum,
        gstPct: r.gstPct,
        taxable: r.taxableValue,
        taxAmt: r.gstAmt,
        total: r.lineTotal,
      })),
      additionalLedgers: computed.addDetails
        .filter((a) => a.amt > 0)
        .map((a) => ({
          name: a.label,
          kind: a.kind,
          amount: a.amt,
          gstPct: a.gstPct,
          taxAmt: Math.abs(a.taxAmt),
        })),
      subtotal: computed.itemsSubtotal + computed.additionalChargesNet,
      cgstTotal: computed.cgstTotal,
      sgstTotal: computed.sgstTotal,
      igstTotal: computed.igstTotal,
      roundOff: computed.roundVal,
      grandTotal: computed.grandTotal,
      amountInWords: amountInIndianWords(computed.grandTotal),
      notes: narration,
      vehicleNo: ewbVehicleNo,
      lrNo,
      terms: termsText,
    };
  }

  function handleDirectPdfDownload() {
    downloadBeautifulInvoicePdf(buildPdfPayload());
    onStatus("Downloaded beautiful PDF invoice!");
  }

  async function handleGenerateEwayBill() {
    if (!currentEntity) return;
    setBusy(true);
    onError(null);
    setEwbResult(null);
    try {
      const invNo = savedInvoice?.voucher_number ?? `${activeSeries.prefix}-DRAFT`;
      const parts = postingDate.split("-");
      const docDate = parts.length === 3 ? `${parts[2]}/${parts[1]}/${parts[0]}` : "07/12/2026";
      const fromState = Number((currentEntity.gstin ?? "").slice(0, 2)) || 27;
      const toState = Number(partyGstin.slice(0, 2)) || fromState;

      const res = await fetch("/api/gst/gsp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "ewaybill_generate",
          entityId: currentEntity.id,
          supplyType: isSales ? "O" : "I",
          docType: "INV",
          docNo: invNo,
          docDate,
          fromGstin: currentEntity.gstin || "00AAAAA0000A1ZT",
          fromTrdName: currentEntity.name,
          fromStateCode: fromState,
          toGstin: partyGstin || "00AAAAA0000A1ZT",
          toTrdName: partyName || "Buyer",
          toStateCode: toState,
          totalValue: computed.itemsSubtotal + computed.additionalChargesNet,
          cgstValue: computed.cgstTotal,
          sgstValue: computed.sgstTotal,
          igstValue: computed.igstTotal,
          totInvValue: computed.grandTotal,
          transMode: ewbTransMode,
          transDistance: Number(ewbDistanceKm) || 25,
          vehicleNo: ewbVehicleNo || "DL01LAN0125",
          itemList: computed.rowDetails.map((r) => ({
            productName: r.description || "Supply",
            hsnCode: Number(r.hsnCode) || 8471,
            quantity: r.qtyNum || 1,
            qtyUnit: r.unit,
            taxableAmount: r.taxableValue,
            sgstRate: isInterState ? 0 : r.gstPct / 2,
            cgstRate: isInterState ? 0 : r.gstPct / 2,
            igstRate: isInterState ? r.gstPct : 0,
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "E-Way Bill error");
      const ewbNo = String(json.result?.ewayBillNo ?? json.ewbNo ?? `EWB-${Date.now().toString().slice(-10)}`);
      setEwbResult(`E-Way Bill Generated: ${ewbNo}`);

      const targetId = savedInvoice?.id ?? lastPostedVoucher?.id;
      if (targetId) {
        await fetch("/api/accounting/vouchers", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ voucherId: targetId, tenantId, ewayBillNo: ewbNo }),
        });
        setSavedInvoice((prev) => (prev ? { ...prev, eway_bill_no: ewbNo } : prev));
        await onReloadWorkspace();
      }
      onStatus(`E-Way Bill ${ewbNo} linked to ${invNo}!`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "E-Way Bill failed");
    } finally {
      setBusy(false);
    }
  }

  const dueDate = addDaysToIso(postingDate, Number(paymentTermsDays) || 30);
  const configRow = configRowId ? computed.rowDetails.find((r) => r.id === configRowId) ?? null : null;

  return (
    <div className="space-y-4 text-slate-800">
      {/* Top Action Header Bar (myBillBook Clean Header) */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-base font-bold text-slate-900">
            {alteringVoucher
              ? `Edit ${alteringVoucher.voucher_number}`
              : isJournal
                ? "Create Journal Voucher"
                : isStockJournal
                  ? "Stock Transfer"
                  : isSales
                    ? "Create Sales Invoice"
                    : "Create Purchase Bill"}
          </h2>

          {/* Company Selector Pill */}
          <div className="flex items-center gap-1.5 bg-slate-100 border border-slate-200 rounded-lg px-2.5 py-1 text-xs">
            <Building2 className="h-3.5 w-3.5 text-[#4c3cce]" />
            <select
              value={currentEntity?.id ?? ""}
              onChange={(e) => onSelectEntityId(e.target.value)}
              className="bg-transparent font-semibold text-slate-800 focus:outline-none"
            >
              {entities.map((ent) => (
                <option key={ent.id} value={ent.id}>
                  {ent.name} ({ent.company_code}) — {ent.is_gst_registered ? "GST" : "Non-GST"}
                </option>
              ))}
            </select>
          </div>
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
              isGstActive
                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                : "bg-amber-50 text-amber-700 border border-amber-200"
            }`}
          >
            {isGstActive ? "GST Enabled" : "Non-GST Business"}
          </span>
        </div>

        {/* Voucher Mode Switcher + PDF Format & Preview */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-slate-100 p-0.5 border border-slate-200 text-xs">
            {(
              [
                ["SALES", "Sales"],
                ["PURCHASE", "Purchase"],
                ["JOURNAL", "Journal"],
                ["MANUFACTURING", "Stock Transfer"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => onSwitchVoucherType(id)}
                className={`px-2.5 py-1 rounded-md font-medium transition ${
                  voucherType === id
                    ? "bg-[#4c3cce] text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {!isJournal && !isStockJournal && (
            <>
              <select
                value={invoiceFormat}
                onChange={(e) => setInvoiceFormat(e.target.value as InvoiceFormatId)}
                aria-label="Invoice PDF Theme"
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700"
              >
                <option value="modern">Theme: Indigo Modern</option>
                <option value="classic">Theme: Royal GST A4</option>
                <option value="thermal">Theme: 80mm POS</option>
                <option value="minimal">Theme: Clean Minimal</option>
              </select>
              <button
                type="button"
                onClick={() => setShowPreviewModal(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Eye className="h-3.5 w-3.5 text-[#4c3cce]" /> Preview
              </button>
              <button
                type="button"
                onClick={handleDirectPdfDownload}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#4c3cce]/30 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-100"
              >
                <FileDown className="h-3.5 w-3.5" /> Download PDF
              </button>
            </>
          )}
        </div>
      </div>

      {alteringVoucher && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-2 flex items-center justify-between text-xs text-amber-900">
          <span>
            Editing existing voucher <strong>{alteringVoucher.voucher_number}</strong>. Click Save to update books.
          </span>
          <button type="button" onClick={() => onCancelAlter?.()} className="font-semibold underline">
            Cancel Edit
          </button>
        </div>
      )}

      {/* JOURNAL VOUCHER CLEAN MODE */}
      {isJournal ? (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500">Voucher Date</label>
                <input
                  type="date"
                  value={postingDate}
                  onChange={(e) => setPostingDate(e.target.value)}
                  className="mt-0.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500">Reference No.</label>
                <input
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  placeholder="Optional ref..."
                  className="mt-0.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                />
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setEditingAccountId(null);
                setNewLedgerName("");
                setNewLedgerGroup("EXPENSE");
                setShowNewLedgerModal("JV");
              }}
              className="rounded-lg border border-[#4c3cce]/30 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-100"
            >
              + Create Ledger
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 text-left text-xs font-semibold text-slate-500 border-b border-slate-200">
                  <th className="py-2.5 px-3 w-24">Dr / Cr</th>
                  <th className="py-2.5 px-3">Ledger Account</th>
                  <th className="py-2.5 px-3 text-right w-40">Debit (₹)</th>
                  <th className="py-2.5 px-3 text-right w-40">Credit (₹)</th>
                  <th className="py-2.5 px-3 w-12"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {jvRows.map((jr) => (
                  <tr key={jr.id}>
                    <td className="py-2 px-3">
                      <select
                        value={jr.side}
                        onChange={(e) =>
                          setJvRows((prev) =>
                            prev.map((x) => (x.id === jr.id ? { ...x, side: e.target.value as "Dr" | "Cr" } : x))
                          )
                        }
                        className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-bold"
                      >
                        <option value="Dr">Dr</option>
                        <option value="Cr">Cr</option>
                      </select>
                    </td>
                    <td className="py-2 px-3">
                      <select
                        value={jr.accountId || accounts[0]?.id}
                        onChange={(e) =>
                          setJvRows((prev) =>
                            prev.map((x) => (x.id === jr.id ? { ...x, accountId: e.target.value } : x))
                          )
                        }
                        className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-800"
                      >
                        {accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} ({a.gl_code})
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 px-3 text-right">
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
                          className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-right font-mono text-sm"
                        />
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right">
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
                          className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-right font-mono text-sm"
                        />
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-center">
                      {jvRows.length > 2 && (
                        <button
                          type="button"
                          onClick={() => setJvRows((prev) => prev.filter((x) => x.id !== jr.id))}
                          className="text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() =>
                setJvRows((prev) => [
                  ...prev,
                  { id: `jv_${Date.now()}`, side: "Dr", accountId: accounts[0]?.id ?? "", amount: "0", refNote: "" },
                ])
              }
              className="rounded-lg border border-dashed border-[#4c3cce] px-3 py-1.5 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-50"
            >
              + Add Dr/Cr Row
            </button>
            <div className="flex items-center gap-6 text-sm font-bold">
              <span>Debit: ₹{formatInr(jvTotals.dr)}</span>
              <span>Credit: ₹{formatInr(jvTotals.cr)}</span>
              <span className={jvTotals.balanced ? "text-emerald-600" : "text-rose-600"}>
                {jvTotals.balanced ? "Balanced" : "Unbalanced"}
              </span>
            </div>
          </div>

          <input
            value={narration}
            onChange={(e) => setNarration(e.target.value)}
            placeholder="Journal narration / notes..."
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
          />

          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleSaveInvoice(false)}
              className="rounded-lg bg-[#4c3cce] px-5 py-2 text-sm font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
            >
              {busy ? "Saving..." : "Save Journal Voucher"}
            </button>
          </div>
        </div>
      ) : isStockJournal ? (
        /* STOCK TRANSFER CLEAN MODE */
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Stock Transfer / Material Consumption</h3>
              <p className="text-xs text-slate-500">Record raw material consumed on the left and finished stock produced on the right.</p>
            </div>
            <input
              type="date"
              value={postingDate}
              onChange={(e) => setPostingDate(e.target.value)}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Source */}
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 border-b border-slate-200">
                Source (Consumed)
              </div>
              <div className="p-3 space-y-2">
                {sjSourceRows.map((sr) => (
                  <div key={sr.id} className="grid grid-cols-12 gap-2 items-center text-xs">
                    <div className="col-span-6 space-y-1">
                      <input
                        value={sr.itemName}
                        onChange={(e) =>
                          setSjSourceRows((p) =>
                            p.map((x) => (x.id === sr.id ? { ...x, itemName: e.target.value, itemId: "" } : x))
                          )
                        }
                        placeholder="Item name..."
                        className="w-full rounded border border-slate-200 px-2.5 py-1.5 font-medium"
                      />
                      {inventoryItems.length > 0 && (
                        <select
                          value={sr.itemId}
                          onChange={(e) => {
                            const it = inventoryItems.find((i) => i.id === e.target.value);
                            if (it) {
                              setSjSourceRows((p) =>
                                p.map((x) =>
                                  x.id === sr.id
                                    ? { ...x, itemId: it.id, itemName: it.name, rate: String(it.avg_cost || 0), unit: it.unit }
                                    : x
                                )
                              );
                            }
                          }}
                          className="w-full rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600"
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
                      type="number"
                      step="0.01"
                      value={sr.qty}
                      onChange={(e) =>
                        setSjSourceRows((p) => p.map((x) => (x.id === sr.id ? { ...x, qty: e.target.value } : x)))
                      }
                      placeholder="Qty"
                      className="col-span-3 rounded border border-slate-200 px-2 py-1.5 text-right font-mono"
                    />
                    <input
                      type="number"
                      step="0.01"
                      value={sr.rate}
                      onChange={(e) =>
                        setSjSourceRows((p) => p.map((x) => (x.id === sr.id ? { ...x, rate: e.target.value } : x)))
                      }
                      placeholder="Rate"
                      className="col-span-3 rounded border border-slate-200 px-2 py-1.5 text-right font-mono"
                    />
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setSjSourceRows((p) => [
                      ...p,
                      { id: `sjs_${Date.now()}`, itemId: "", itemName: "", godown: "Main Location", qty: "1", rate: "0", unit: "pcs" },
                    ])
                  }
                  className="text-xs font-semibold text-[#4c3cce] hover:underline"
                >
                  + Add Consumed Item
                </button>
              </div>
            </div>

            {/* Destination */}
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 border-b border-slate-200">
                Destination (Produced)
              </div>
              <div className="p-3 space-y-2">
                {sjDestRows.map((dr) => (
                  <div key={dr.id} className="grid grid-cols-12 gap-2 items-center text-xs">
                    <div className="col-span-6 space-y-1">
                      <input
                        value={dr.itemName}
                        onChange={(e) =>
                          setSjDestRows((p) =>
                            p.map((x) => (x.id === dr.id ? { ...x, itemName: e.target.value, itemId: "" } : x))
                          )
                        }
                        placeholder="Finished item..."
                        className="w-full rounded border border-slate-200 px-2.5 py-1.5 font-medium"
                      />
                      {inventoryItems.length > 0 && (
                        <select
                          value={dr.itemId}
                          onChange={(e) => {
                            const it = inventoryItems.find((i) => i.id === e.target.value);
                            if (it) {
                              setSjDestRows((p) =>
                                p.map((x) =>
                                  x.id === dr.id
                                    ? { ...x, itemId: it.id, itemName: it.name, rate: String(it.avg_cost || 0), unit: it.unit }
                                    : x
                                )
                              );
                            }
                          }}
                          className="w-full rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600"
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
                      type="number"
                      step="0.01"
                      value={dr.qty}
                      onChange={(e) =>
                        setSjDestRows((p) => p.map((x) => (x.id === dr.id ? { ...x, qty: e.target.value } : x)))
                      }
                      placeholder="Qty"
                      className="col-span-3 rounded border border-slate-200 px-2 py-1.5 text-right font-mono"
                    />
                    <input
                      type="number"
                      step="0.01"
                      value={dr.rate}
                      onChange={(e) =>
                        setSjDestRows((p) => p.map((x) => (x.id === dr.id ? { ...x, rate: e.target.value } : x)))
                      }
                      placeholder="Rate"
                      className="col-span-3 rounded border border-slate-200 px-2 py-1.5 text-right font-mono"
                    />
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setSjDestRows((p) => [
                      ...p,
                      { id: `sjd_${Date.now()}`, itemId: "", itemName: "", godown: "Main Location", qty: "1", rate: "0", unit: "pcs" },
                    ])
                  }
                  className="text-xs font-semibold text-[#4c3cce] hover:underline"
                >
                  + Add Produced Item
                </button>
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleSaveInvoice(false)}
              className="rounded-lg bg-[#4c3cce] px-5 py-2 text-sm font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
            >
              {busy ? "Saving..." : "Save Stock Transfer"}
            </button>
          </div>
        </div>
      ) : (
        /* ===================== MYBILLBOOK SALES & PURCHASE INVOICE BUILDER ===================== */
        <>
          {/* Card 1: Bill To Party + Invoice Metadata */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-sm grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
            {/* Left: Bill To Party */}
            <div className="lg:col-span-6 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  {isSales ? "Bill To (Customer)" : "Bill From (Supplier)"}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingPartyId(null);
                      setNewPartyName(partyQuery);
                      setNewPartyType(isSales ? "CUSTOMER" : "VENDOR");
                      setNewPartyPhone("");
                      setNewPartyEmail("");
                      setNewPartyGstin("");
                      setNewPartyPan("");
                      setShowNewPartyModal(true);
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#4c3cce] hover:underline"
                  >
                    <UserPlus className="h-3.5 w-3.5" /> + Add Party
                  </button>
                  {selectedPartyId && (
                    <button
                      type="button"
                      onClick={() => {
                        const p = parties.find((x) => x.id === selectedPartyId);
                        if (!p) return;
                        setEditingPartyId(p.id);
                        setNewPartyName(p.name);
                        setNewPartyType((p.party_type as typeof newPartyType) || "CUSTOMER");
                        setNewPartyPhone(p.phone || "");
                        setNewPartyEmail(p.email || "");
                        setNewPartyGstin(p.gstin || "");
                        setNewPartyPan(p.pan || "");
                        setNewPartyBankName(p.bank_name || "");
                        setNewPartyBankAcc(p.bank_account_no || "");
                        setNewPartyBankIfsc(p.bank_ifsc || "");
                        setShowNewPartyModal(true);
                      }}
                      className="text-xs font-medium text-slate-500 hover:text-slate-900"
                    >
                      Edit
                    </button>
                  )}
                </div>
              </div>

              <div className="relative">
                <input
                  value={partyQuery}
                  onFocus={() => setPartyDropdownOpen(true)}
                  onChange={(e) => {
                    setPartyQuery(e.target.value);
                    setPartyName(e.target.value);
                    setSelectedPartyId("");
                    setPartyDropdownOpen(true);
                  }}
                  placeholder="Search party by name, mobile or GSTIN..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 focus:border-[#4c3cce] focus:outline-none focus:ring-2 focus:ring-[#4c3cce]/15"
                />

                {partyDropdownOpen && (
                  <div className="absolute left-0 right-0 top-full z-30 mt-1 rounded-xl border border-slate-200 bg-white shadow-xl max-h-60 overflow-y-auto">
                    {filteredParties.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => selectExistingParty(p)}
                        className="w-full text-left px-3 py-2 hover:bg-indigo-50 border-b border-slate-100 flex items-center justify-between"
                      >
                        <div>
                          <div className="text-sm font-semibold text-slate-900">{p.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {p.phone ? `${p.phone} • ` : ""}
                            {p.gstin || "Unregistered"}
                          </div>
                        </div>
                        <span className="text-[11px] font-medium text-[#4c3cce]">{p.party_type}</span>
                      </button>
                    ))}
                    <div className="p-2 bg-slate-50 flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => {
                          setPartyDropdownOpen(false);
                          setEditingPartyId(null);
                          setNewPartyName(partyQuery);
                          setShowNewPartyModal(true);
                        }}
                        className="text-xs font-bold text-[#4c3cce] hover:underline"
                      >
                        + Create {partyQuery ? `"${partyQuery}"` : "New Party"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPartyDropdownOpen(false)}
                        className="text-xs text-slate-500"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                <div className="bg-slate-50 rounded-lg px-2.5 py-1.5 border border-slate-200">
                  <div className="text-[10px] text-slate-500">Ledger Account</div>
                  <select
                    value={resolvedPartyGlId}
                    onChange={(e) => setPartyGlId(e.target.value)}
                    className="w-full bg-transparent font-semibold text-slate-800 focus:outline-none truncate"
                  >
                    {partyGroupAccounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="bg-slate-50 rounded-lg px-2.5 py-1.5 border border-slate-200">
                  <div className="text-[10px] text-slate-500">Current Balance</div>
                  <div className="font-mono font-bold text-slate-900">
                    ₹{formatInr(Math.abs(partyGlBalance))} {partyGlBalance >= 0 ? "Dr" : "Cr"}
                  </div>
                </div>
                {isGstActive && (
                  <div className="bg-slate-50 rounded-lg px-2.5 py-1.5 border border-slate-200">
                    <div className="text-[10px] text-slate-500">Party GSTIN</div>
                    <input
                      value={partyGstin}
                      onChange={(e) => setPartyGstin(e.target.value.toUpperCase())}
                      placeholder="Unregistered"
                      className="w-full bg-transparent font-mono font-semibold text-slate-800 uppercase focus:outline-none"
                    />
                  </div>
                )}
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => setShowShipTo((v) => !v)}
                  className="text-xs font-medium text-[#4c3cce] hover:underline"
                >
                  {showShipTo ? "− Hide Shipping Address" : "+ Add Shipping / Consignee Address"}
                </button>
                {showShipTo && (
                  <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      value={consigneeName}
                      onChange={(e) => setConsigneeName(e.target.value)}
                      placeholder="Ship To Name"
                      className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                    />
                    <input
                      value={consigneeGstin}
                      onChange={(e) => setConsigneeGstin(e.target.value.toUpperCase())}
                      placeholder="Ship To GSTIN"
                      className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-mono uppercase"
                    />
                    <input
                      value={consigneeAddress}
                      onChange={(e) => setConsigneeAddress(e.target.value)}
                      placeholder="Delivery Address & Pincode"
                      className="sm:col-span-2 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Right: Invoice Meta */}
            <div className="lg:col-span-6 p-4 grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Invoice Prefix / Series</label>
                <div className="flex gap-1">
                  <select
                    value={activeSeries.id}
                    onChange={(e) => setSelectedSeriesId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-medium text-slate-800"
                  >
                    {seriesOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.prefix} — {s.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => setShowNewSeriesModal(true)}
                    className="rounded-lg border border-slate-300 px-2 text-[#4c3cce] font-bold"
                    title="New Prefix"
                  >
                    +
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Invoice Number</label>
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono font-bold text-slate-900">
                  {savedInvoice?.voucher_number ?? `${activeSeries.prefix}-AUTO`}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Invoice Date</label>
                <input
                  type="date"
                  value={postingDate}
                  onChange={(e) => setPostingDate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Payment Terms (Days)</label>
                <input
                  type="number"
                  value={paymentTermsDays}
                  onChange={(e) => setPaymentTermsDays(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Due Date</label>
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-slate-700">
                  {dueDate}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Place of Supply</label>
                <select
                  value={supplyMode}
                  onChange={(e) => setSupplyMode(e.target.value as typeof supplyMode)}
                  className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-medium"
                >
                  <option value="AUTO">Auto ({isInterState ? "IGST" : "CGST+SGST"})</option>
                  <option value="INTRA">Local (CGST + SGST)</option>
                  <option value="INTER">Interstate (IGST)</option>
                </select>
              </div>

              <div className="col-span-2 sm:col-span-3">
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[11px] font-medium text-slate-500">
                    {isSales ? "Primary Sales Ledger Account" : "Primary Purchase Ledger Account"}
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingAccountId(null);
                      setNewLedgerName("");
                      setNewLedgerGroup(isSales ? "REVENUE" : "EXPENSE");
                      setShowNewLedgerModal("MAIN");
                    }}
                    className="text-[11px] font-semibold text-[#4c3cce] hover:underline"
                  >
                    + Create Ledger
                  </button>
                </div>
                <select
                  value={resolvedMainLedgerId}
                  onChange={(e) => setMainLedgerId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold text-slate-800"
                >
                  {primaryGroupAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.gl_code})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {/* Card 2: Wide Clean Items / Services Table (Full Visibility on Item Names!) */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-visible">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Items / Services
              </h3>
              <button
                type="button"
                onClick={() => {
                  setNewItemSku("");
                  setNewItemName("");
                  setNewItemHsn("8471");
                  setNewItemGstRate("18");
                  setNewItemUnit("pcs");
                  setNewItemRate("0");
                  setNewItemOpeningQty("0");
                  setShowNewStockItemModal(true);
                }}
                className="text-xs font-semibold text-[#4c3cce] hover:underline"
              >
                + Create Stock Item
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-2.5 px-3 text-center w-10">NO</th>
                    <th className="py-2.5 px-3 text-left min-w-[280px]">ITEMS / SERVICES</th>
                    {isGstActive && <th className="py-2.5 px-2 text-center w-28">HSN / SAC</th>}
                    <th className="py-2.5 px-2 text-right w-24">QTY</th>
                    <th className="py-2.5 px-2 text-center w-20">UNIT</th>
                    <th className="py-2.5 px-2 text-right w-32">PRICE / ITEM (₹)</th>
                    {isGstActive && <th className="py-2.5 px-2 text-center w-24">TAX</th>}
                    <th className="py-2.5 px-3 text-right w-32">AMOUNT (₹)</th>
                    <th className="py-2.5 px-2 w-16"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {computed.rowDetails.map((r, index) => (
                    <tr key={r.id} className="hover:bg-slate-50/70 align-top">
                      <td className="py-3 px-3 text-center text-xs font-semibold text-slate-400">
                        {index + 1}
                      </td>
                      <td className="py-2 px-3 relative">
                        <div className="flex items-center gap-1.5">
                          <input
                            value={r.description}
                            onFocus={() => setActiveItemPickerRowId(r.id)}
                            onChange={(e) => {
                              updateRow(r.id, { description: e.target.value });
                              setActiveItemPickerRowId(r.id);
                            }}
                            placeholder="Type or pick item / service name..."
                            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 focus:border-[#4c3cce] focus:outline-none focus:ring-2 focus:ring-[#4c3cce]/15"
                          />
                          {isGstActive && (
                            <button
                              type="button"
                              onClick={() => suggestHsnForRow(r)}
                              title="AI Suggest HSN & GST"
                              className="shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-2 text-[#4c3cce] hover:bg-indigo-50"
                            >
                              <Wand2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>

                        {activeItemPickerRowId === r.id && (
                          <div className="absolute left-3 right-3 top-12 z-40 rounded-xl border border-slate-200 bg-white shadow-2xl text-xs">
                            <div className="flex items-center justify-between px-3 py-2 border-b border-slate-100 bg-slate-50 rounded-t-xl">
                              <span className="font-bold text-slate-700">Stock Items</span>
                              <div className="flex items-center gap-3">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setNewItemSku("");
                                    setNewItemName(r.description);
                                    setNewItemHsn(r.hsnCode || "8471");
                                    setNewItemGstRate(r.gstRate || "18");
                                    setNewItemUnit(r.unit || "pcs");
                                    setNewItemRate(r.rate || "0");
                                    setShowNewStockItemModal(true);
                                  }}
                                  className="font-bold text-[#4c3cce] hover:underline"
                                >
                                  + Create New Item
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setActiveItemPickerRowId(null)}
                                  className="text-slate-500 hover:text-slate-800"
                                >
                                  Close
                                </button>
                              </div>
                            </div>
                            <div className="max-h-48 overflow-y-auto divide-y divide-slate-100">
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
                                        unit: it.unit || "pcs",
                                        rate: String(it.avg_cost || 0),
                                        gstRate: String(it.gst_rate || 18),
                                      });
                                      setActiveItemPickerRowId(null);
                                    }}
                                    className="w-full px-3 py-2 text-left hover:bg-indigo-50 flex items-center justify-between gap-2"
                                  >
                                    <div>
                                      <div className="font-semibold text-slate-900">{it.name}</div>
                                      <div className="text-[11px] text-slate-500">
                                        SKU: {it.sku} • HSN {it.hsn_code} • GST {Number(it.gst_rate)}%
                                      </div>
                                    </div>
                                    <div className="text-right font-mono">
                                      <div className="font-semibold text-slate-900">₹{Number(it.avg_cost)}</div>
                                      <div className="text-[11px] text-slate-500">
                                        Stock: {Number(it.qty_on_hand)} {it.unit}
                                      </div>
                                    </div>
                                  </button>
                                ))}
                              {inventoryItems.length === 0 && (
                                <div className="px-3 py-3 text-slate-500">
                                  No saved items yet. Click &quot;+ Create New Item&quot; to add one.
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                      </td>

                      {isGstActive && (
                        <td className="py-2 px-2">
                          <input
                            value={r.hsnCode}
                            onChange={(e) => updateRow(r.id, { hsnCode: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 px-2 py-2 text-center font-mono text-xs"
                          />
                        </td>
                      )}

                      <td className="py-2 px-2">
                        <input
                          type="number"
                          step="0.01"
                          value={r.qty}
                          onChange={(e) => updateRow(r.id, { qty: e.target.value })}
                          className="w-full rounded-lg border border-slate-300 px-2 py-2 text-right font-mono text-sm"
                        />
                      </td>

                      <td className="py-2 px-2">
                        <select
                          value={r.unit}
                          onChange={(e) => updateRow(r.id, { unit: e.target.value })}
                          className="w-full rounded-lg border border-slate-300 px-1.5 py-2 text-xs"
                        >
                          <option value="pcs">PCS</option>
                          <option value="NOS">NOS</option>
                          <option value="KGS">KGS</option>
                          <option value="BOX">BOX</option>
                          <option value="MTR">MTR</option>
                        </select>
                      </td>

                      <td className="py-2 px-2">
                        <input
                          type="number"
                          step="0.01"
                          value={r.rate}
                          onChange={(e) => updateRow(r.id, { rate: e.target.value })}
                          className="w-full rounded-lg border border-slate-300 px-2.5 py-2 text-right font-mono text-sm"
                        />
                      </td>

                      {isGstActive && (
                        <td className="py-2 px-2">
                          <select
                            value={computed.isBillOfSupply ? "0" : r.gstRate}
                            disabled={computed.isBillOfSupply}
                            onChange={(e) => updateRow(r.id, { gstRate: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 px-2 py-2 font-mono text-xs"
                          >
                            <option value="0">0%</option>
                            <option value="5">5%</option>
                            <option value="12">12%</option>
                            <option value="18">18%</option>
                            <option value="28">28%</option>
                          </select>
                        </td>
                      )}

                      <td className="py-3 px-3 text-right font-mono font-bold text-slate-900">
                        ₹{formatInr(r.lineTotal)}
                      </td>

                      <td className="py-2.5 px-2 text-center">
                        <div className="flex items-center justify-center gap-1">
                          {isGstActive && (
                            <button
                              type="button"
                              title="Item Taxability, Sec 15 & RCM Settings"
                              onClick={() => setConfigRowId(r.id)}
                              className="p-1 text-slate-400 hover:text-[#4c3cce]"
                            >
                              <Settings2 className="h-4 w-4" />
                            </button>
                          )}
                          {rows.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setRows((prev) => prev.filter((x) => x.id !== r.id))}
                              className="p-1 text-slate-400 hover:text-rose-600"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="p-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setRows((prev) => [...prev, makeEmptyItemRow()])}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#4c3cce] bg-indigo-50/40 px-4 py-2 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-50"
              >
                <Plus className="h-4 w-4" /> Add Item
              </button>
              <div className="text-xs text-slate-500">
                Subtotal ({rows.length} {rows.length === 1 ? "item" : "items"}):{" "}
                <strong className="font-mono text-slate-900">₹{formatInr(computed.itemsSubtotal)}</strong>
              </div>
            </div>
          </div>

          {/* Card 3: Bottom 2 Columns — Additional Ledgers / Notes (Left) + Totals Summary (Right) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left: Additional Ledgers + Collapsible Notes/EWB/Drive */}
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-4">
              {/* Unlimited Additional Ledgers (Charges / Discounts) */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Additional Ledgers (Charges &amp; Discounts)
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Add Shipping, Packing, Installation, Discount or any GL Ledger directly to this invoice.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => addAdditionalLedgerRow("CHARGE")}
                      className="rounded-lg border border-[#4c3cce]/30 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-100"
                    >
                      + Add Charge Ledger
                    </button>
                    <button
                      type="button"
                      onClick={() => addAdditionalLedgerRow("DISCOUNT")}
                      className="rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                    >
                      + Add Discount
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAccountId(null);
                        setNewLedgerName("");
                        setNewLedgerGroup("EXPENSE");
                        setShowNewLedgerModal("ADD_ROW");
                      }}
                      className="text-xs font-semibold text-slate-600 hover:text-[#4c3cce]"
                    >
                      + New Ledger
                    </button>
                  </div>
                </div>

                {additionalLedgers.length > 0 && (
                  <div className="space-y-2 border border-slate-200 rounded-lg p-3 bg-slate-50/70">
                    {additionalLedgers.map((add) => (
                      <div key={add.id} className="grid grid-cols-12 gap-2 items-center text-xs">
                        <select
                          value={add.kind}
                          onChange={(e) =>
                            setAdditionalLedgers((p) =>
                              p.map((x) => (x.id === add.id ? { ...x, kind: e.target.value as "CHARGE" | "DISCOUNT" } : x))
                            )
                          }
                          className="col-span-3 sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-semibold"
                        >
                          <option value="CHARGE">+ Charge</option>
                          <option value="DISCOUNT">- Discount</option>
                        </select>
                        <select
                          value={add.accountId}
                          onChange={(e) => {
                            const acc = accounts.find((a) => a.id === e.target.value);
                            setAdditionalLedgers((p) =>
                              p.map((x) =>
                                x.id === add.id
                                  ? { ...x, accountId: e.target.value, label: acc?.name ?? x.label }
                                  : x
                              )
                            );
                          }}
                          className="col-span-9 sm:col-span-4 rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-medium"
                        >
                          {additionalEligibleLedgers.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name} ({a.gl_code})
                            </option>
                          ))}
                        </select>
                        <input
                          value={add.label}
                          onChange={(e) =>
                            setAdditionalLedgers((p) =>
                              p.map((x) => (x.id === add.id ? { ...x, label: e.target.value } : x))
                            )
                          }
                          placeholder="Label (e.g. Shipping)"
                          className="col-span-5 sm:col-span-3 rounded-lg border border-slate-300 bg-white px-2 py-1.5"
                        />
                        <input
                          type="number"
                          step="0.01"
                          value={add.amount}
                          onChange={(e) =>
                            setAdditionalLedgers((p) =>
                              p.map((x) => (x.id === add.id ? { ...x, amount: e.target.value } : x))
                            )
                          }
                          placeholder="₹ 0.00"
                          className="col-span-4 sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-right font-mono font-semibold"
                        />
                        <button
                          type="button"
                          onClick={() => setAdditionalLedgers((p) => p.filter((x) => x.id !== add.id))}
                          className="col-span-3 sm:col-span-1 text-center text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="h-4 w-4 mx-auto" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Notes */}
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Notes / Remarks</label>
                <input
                  value={narration}
                  onChange={(e) => setNarration(e.target.value)}
                  placeholder="Optional invoice notes for customer..."
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>

              {/* Collapsible Toggles: Terms, Transport/EWB, Google Drive Attach */}
              <div className="flex flex-wrap gap-3 text-xs pt-1 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowTermsBox((v) => !v)}
                  className="inline-flex items-center gap-1 font-medium text-[#4c3cce] hover:underline"
                >
                  {showTermsBox ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  Terms &amp; Conditions
                </button>
                {isGstActive && (
                  <button
                    type="button"
                    onClick={() => setShowTransportBox((v) => !v)}
                    className="inline-flex items-center gap-1 font-medium text-[#4c3cce] hover:underline"
                  >
                    <Truck className="h-3.5 w-3.5" /> E-Way Bill / Transport
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowDriveBox((v) => !v)}
                  className="inline-flex items-center gap-1 font-medium text-[#4c3cce] hover:underline"
                >
                  <Cloud className="h-3.5 w-3.5" /> Attach Google Drive Doc
                </button>
              </div>

              {showTermsBox && (
                <textarea
                  rows={2}
                  value={termsText}
                  onChange={(e) => setTermsText(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              )}

              {showTransportBox && isGstActive && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                  <input
                    value={ewbVehicleNo}
                    onChange={(e) => setEwbVehicleNo(e.target.value.toUpperCase())}
                    placeholder="Vehicle No (e.g. DL01AB1234)"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono uppercase"
                  />
                  <input
                    value={lrNo}
                    onChange={(e) => setLrNo(e.target.value)}
                    placeholder="LR / Dispatch Doc No."
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                  />
                  <div className="flex gap-1">
                    <select
                      value={ewbTransMode}
                      onChange={(e) => setEwbTransMode(e.target.value as typeof ewbTransMode)}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1.5"
                    >
                      <option value="1">Road</option>
                      <option value="2">Rail</option>
                      <option value="3">Air</option>
                      <option value="4">Ship</option>
                    </select>
                    <input
                      value={ewbDistanceKm}
                      onChange={(e) => setEwbDistanceKm(e.target.value)}
                      placeholder="KM"
                      className="w-16 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-right font-mono"
                    />
                  </div>
                </div>
              )}

              {showDriveBox && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                  <input
                    type="file"
                    multiple
                    onChange={(e) => setUploadFiles(e.target.files)}
                    className="sm:col-span-3 text-xs"
                  />
                  <input
                    value={shareDocName}
                    onChange={(e) => setShareDocName(e.target.value)}
                    placeholder="Or Drive File Name"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                  />
                  <input
                    value={shareDocUrl}
                    onChange={(e) => setShareDocUrl(e.target.value)}
                    placeholder="https://drive.google.com/..."
                    className="sm:col-span-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                  />
                </div>
              )}
            </div>

            {/* Right: Clean Invoice Totals Summary */}
            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-col justify-between space-y-3 text-sm">
              <div className="space-y-2">
                <div className="flex justify-between text-slate-600">
                  <span>Items Taxable Amount</span>
                  <span className="font-mono font-medium text-slate-900">₹{formatInr(computed.itemsSubtotal)}</span>
                </div>

                {computed.additionalChargesPositive > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Additional Charges</span>
                    <span className="font-mono font-medium text-slate-900">
                      + ₹{formatInr(computed.additionalChargesPositive)}
                    </span>
                  </div>
                )}

                {computed.additionalDiscountsPositive > 0 && (
                  <div className="flex justify-between text-emerald-700">
                    <span>Additional Discounts</span>
                    <span className="font-mono font-medium">
                      − ₹{formatInr(computed.additionalDiscountsPositive)}
                    </span>
                  </div>
                )}

                {isGstActive && (
                  <>
                    <div className="flex justify-between items-center text-xs text-slate-500 pt-1">
                      <span>GST Output/Input Ledger</span>
                      <select
                        value={resolvedGstLedgerId}
                        onChange={(e) => setGstTaxLedgerId(e.target.value)}
                        className="rounded border border-slate-200 px-2 py-0.5 text-xs text-slate-700"
                      >
                        {taxLedgers.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    {isInterState ? (
                      <div className="flex justify-between text-slate-600">
                        <span>IGST</span>
                        <span className="font-mono font-medium text-slate-900">₹{formatInr(computed.igstTotal)}</span>
                      </div>
                    ) : (
                      <>
                        <div className="flex justify-between text-slate-600">
                          <span>CGST</span>
                          <span className="font-mono font-medium text-slate-900">₹{formatInr(computed.cgstTotal)}</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span>SGST</span>
                          <span className="font-mono font-medium text-slate-900">₹{formatInr(computed.sgstTotal)}</span>
                        </div>
                      </>
                    )}
                  </>
                )}

                <div className="flex items-center justify-between text-slate-600 pt-1">
                  <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoRoundOff}
                      onChange={(e) => setAutoRoundOff(e.target.checked)}
                      className="accent-[#4c3cce]"
                    />
                    Auto Round Off
                  </label>
                  {autoRoundOff ? (
                    <span className="font-mono text-xs">{computed.roundVal >= 0 ? "+" : ""}{computed.roundVal.toFixed(2)}</span>
                  ) : (
                    <input
                      type="number"
                      step="0.01"
                      value={manualRoundOff}
                      onChange={(e) => setManualRoundOff(e.target.value)}
                      className="w-20 rounded border border-slate-200 px-2 py-0.5 text-right font-mono text-xs"
                    />
                  )}
                </div>

                {features.tds && (
                  <div className="flex items-center justify-between text-xs text-slate-600">
                    <span>TDS ({tdsSection})</span>
                    <div className="flex items-center gap-1">
                      <input
                        value={tdsSection}
                        onChange={(e) => setTdsSection(e.target.value)}
                        className="w-14 rounded border border-slate-200 px-1.5 py-0.5 text-center"
                      />
                      <select
                        value={tdsRate}
                        onChange={(e) => setTdsRate(e.target.value)}
                        className="rounded border border-slate-200 px-1.5 py-0.5"
                      >
                        <option value="0">0%</option>
                        <option value="1">1%</option>
                        <option value="2">2%</option>
                        <option value="10">10%</option>
                      </select>
                    </div>
                  </div>
                )}
              </div>

              <div className="border-t border-slate-200 pt-3">
                <div className="flex items-baseline justify-between">
                  <span className="text-base font-bold text-slate-900">Total Amount</span>
                  <span className="text-2xl font-extrabold font-mono text-[#4c3cce]">
                    ₹{formatInr(computed.grandTotal)}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 mt-1 text-right">
                  {amountInIndianWords(computed.grandTotal)}
                </div>
              </div>
            </div>
          </div>

          {/* Saved Banner + E-Way + Sticky Action Bar */}
          {savedInvoice && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-emerald-900">
                <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                Saved Invoice: <span className="font-mono">{savedInvoice.voucher_number}</span>
                {savedInvoice.eway_bill_no && (
                  <span className="rounded bg-white px-2 py-0.5 text-xs font-mono border border-emerald-200">
                    EWB: {savedInvoice.eway_bill_no}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setShowPreviewModal(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  <Eye className="h-3.5 w-3.5" /> Preview
                </button>
                <button
                  type="button"
                  onClick={handleDirectPdfDownload}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#3f31b8]"
                >
                  <FileDown className="h-3.5 w-3.5" /> Download PDF
                </button>
                {isGstActive && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleGenerateEwayBill}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    <Truck className="h-3.5 w-3.5" /> Generate E-Way Bill
                  </button>
                )}
              </div>
            </div>
          )}

          {ewbResult && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900">
              {ewbResult}
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-slate-500">
              Double-entry balanced automatically across Party, Items, Additional Ledgers &amp; Tax accounts.
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDirectPdfDownload}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Printer className="h-3.5 w-3.5" /> Download PDF
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleSaveInvoice(true)}
                className="rounded-lg border border-[#4c3cce] bg-white px-4 py-2 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-50 disabled:opacity-50"
              >
                Save &amp; New
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => handleSaveInvoice(false)}
                className="rounded-lg bg-[#4c3cce] px-5 py-2 text-xs font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50 shadow-sm"
              >
                {busy ? "Saving..." : alteringVoucher ? "Update Invoice" : "Save Invoice"}
              </button>
            </div>
          </div>
        </>
      )}

      {/* ===================== CLEAN IN-PAGE INVOICE PREVIEW MODAL ===================== */}
      {showPreviewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <div className="w-full max-w-3xl bg-white rounded-2xl shadow-2xl overflow-hidden my-auto">
            <div className="px-5 py-3 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-3">
                <span className="font-bold text-sm">Invoice Preview</span>
                <select
                  value={invoiceFormat}
                  onChange={(e) => setInvoiceFormat(e.target.value as InvoiceFormatId)}
                  className="rounded bg-slate-800 border border-slate-700 px-2.5 py-1 text-xs"
                >
                  <option value="modern">Indigo Modern</option>
                  <option value="classic">Royal GST A4</option>
                  <option value="thermal">80mm Retail POS</option>
                  <option value="minimal">Clean Minimal</option>
                </select>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDirectPdfDownload}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#3f31b8]"
                >
                  <FileDown className="h-3.5 w-3.5" /> Download PDF
                </button>
                <button
                  type="button"
                  onClick={() => setShowPreviewModal(false)}
                  className="p-1 text-slate-300 hover:text-white"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="p-6 max-h-[80vh] overflow-y-auto bg-slate-100">
              <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
                <div
                  className={`p-5 text-white flex justify-between items-start ${
                    invoiceFormat === "classic"
                      ? "bg-blue-900"
                      : invoiceFormat === "minimal"
                        ? "bg-slate-800"
                        : "bg-[#4c3cce]"
                  }`}
                >
                  <div>
                    <div className="text-xl font-bold">{currentEntity?.name ?? "My Business"}</div>
                    <div className="text-xs opacity-90 mt-1">
                      {isGstActive ? `GSTIN: ${currentEntity?.gstin || "Active"}` : "Non-GST Business"} • Code:{" "}
                      {currentEntity?.company_code}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-sm font-bold tracking-wider uppercase">
                      {isGstActive ? (isSales ? "TAX INVOICE" : "PURCHASE BILL") : activeSeries.name}
                    </div>
                    <div className="text-xs font-mono mt-1">
                      #{savedInvoice?.voucher_number ?? `${activeSeries.prefix}-DRAFT`}
                    </div>
                    <div className="text-[11px] opacity-90">
                      Date: {postingDate} | Due: {dueDate}
                    </div>
                  </div>
                </div>

                <div className="p-5 space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                    <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                      <div className="font-bold text-[#4c3cce] uppercase text-[10px]">Bill To</div>
                      <div className="font-bold text-sm text-slate-900 mt-1">
                        {partyName || "Cash / Walk-in Customer"}
                      </div>
                      {isGstActive && (
                        <div className="text-slate-600 font-mono">GSTIN: {partyGstin || "Unregistered"}</div>
                      )}
                      {partyPhone && <div className="text-slate-600">Phone: {partyPhone}</div>}
                    </div>
                    <div className="rounded-lg bg-slate-50 border border-slate-200 p-3">
                      <div className="font-bold text-[#4c3cce] uppercase text-[10px]">Place of Supply &amp; Ship To</div>
                      <div className="font-semibold text-slate-900 mt-1">{placeOfSupplyLabel}</div>
                      <div className="text-slate-600">
                        {showShipTo && consigneeName ? `${consigneeName} — ${consigneeAddress}` : "Same as Billing"}
                      </div>
                    </div>
                  </div>

                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-100 text-slate-700 border-y border-slate-200">
                        <th className="py-2 px-2 text-left">#</th>
                        <th className="py-2 px-2 text-left">Item / Description</th>
                        {isGstActive && <th className="py-2 px-2 text-center">HSN</th>}
                        <th className="py-2 px-2 text-right">Qty</th>
                        <th className="py-2 px-2 text-right">Rate</th>
                        {isGstActive && <th className="py-2 px-2 text-right">GST</th>}
                        <th className="py-2 px-2 text-right">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {computed.rowDetails.map((r, i) => (
                        <tr key={r.id}>
                          <td className="py-2 px-2">{i + 1}</td>
                          <td className="py-2 px-2 font-semibold text-slate-900">{r.description || "Item"}</td>
                          {isGstActive && <td className="py-2 px-2 text-center font-mono">{r.hsnCode}</td>}
                          <td className="py-2 px-2 text-right font-mono">
                            {r.qtyNum} {r.unit}
                          </td>
                          <td className="py-2 px-2 text-right font-mono">₹{formatInr(r.rateNum)}</td>
                          {isGstActive && <td className="py-2 px-2 text-right font-mono">{r.gstPct}%</td>}
                          <td className="py-2 px-2 text-right font-mono font-bold">₹{formatInr(r.lineTotal)}</td>
                        </tr>
                      ))}
                      {computed.addDetails
                        .filter((a) => a.amt > 0)
                        .map((a) => (
                          <tr key={a.id} className="bg-slate-50/70">
                            <td className="py-1.5 px-2">•</td>
                            <td className="py-1.5 px-2 font-medium text-slate-700">
                              {a.label} ({a.kind === "DISCOUNT" ? "Discount" : "Additional Ledger"})
                            </td>
                            {isGstActive && <td className="py-1.5 px-2 text-center">—</td>}
                            <td className="py-1.5 px-2 text-right">1</td>
                            <td className="py-1.5 px-2 text-right font-mono">
                              {a.kind === "DISCOUNT" ? "−" : "+"}₹{formatInr(a.amt)}
                            </td>
                            {isGstActive && <td className="py-1.5 px-2 text-right font-mono">{a.gstPct}%</td>}
                            <td className="py-1.5 px-2 text-right font-mono font-bold">
                              {a.kind === "DISCOUNT" ? "−" : "+"}₹{formatInr(a.amt + Math.abs(a.taxAmt))}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>

                  <div className="flex flex-col sm:flex-row justify-between gap-4 border-t border-slate-200 pt-4 text-xs">
                    <div className="space-y-1 max-w-sm">
                      <div className="font-bold text-slate-600 uppercase text-[10px]">Amount in Words</div>
                      <div className="font-medium text-slate-900">{amountInIndianWords(computed.grandTotal)}</div>
                      {narration && <div className="text-slate-600 pt-1">Note: {narration}</div>}
                    </div>
                    <div className="w-full sm:w-64 space-y-1 font-mono">
                      <div className="flex justify-between">
                        <span>Taxable Total</span>
                        <span>₹{formatInr(computed.itemsSubtotal + computed.additionalChargesNet)}</span>
                      </div>
                      {isGstActive && (
                        <div className="flex justify-between">
                          <span>{isInterState ? "IGST" : "CGST + SGST"}</span>
                          <span>₹{formatInr(computed.invoiceGstTotal)}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-base font-bold text-[#4c3cce] border-t border-slate-200 pt-1.5">
                        <span>Total</span>
                        <span>₹{formatInr(computed.grandTotal)}</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== INLINE ITEM TAX SETTINGS MODAL ===================== */}
      {configRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-md bg-white rounded-xl shadow-2xl overflow-hidden text-xs">
            <div className="bg-slate-900 text-white px-4 py-3 font-bold flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Sparkles className="h-4 w-4 text-indigo-400" /> Item GST Settings: {configRow.description || "Item"}
              </span>
              <button type="button" onClick={() => setConfigRowId(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Taxability</label>
                  <select
                    value={configRow.taxabilityType}
                    onChange={(e) =>
                      updateRow(configRow.id, {
                        taxabilityType: e.target.value as InvoiceItemRow["taxabilityType"],
                        gstRate: e.target.value === "Taxable" ? configRow.gstRate || "18" : "0",
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                  >
                    <option value="Taxable">Taxable</option>
                    <option value="Exempt">Exempt</option>
                    <option value="Nil Rated">Nil Rated</option>
                    <option value="Non-GST">Non-GST</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Type of Supply</label>
                  <select
                    value={configRow.supplyType}
                    onChange={(e) =>
                      updateRow(configRow.id, { supplyType: e.target.value as InvoiceItemRow["supplyType"] })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                  >
                    <option value="Goods">Goods</option>
                    <option value="Services">Services</option>
                    <option value="Capital Goods">Capital Goods</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Cess %</label>
                  <input
                    type="number"
                    step="0.5"
                    value={configRow.cessRate}
                    onChange={(e) => updateRow(configRow.id, { cessRate: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div className="flex items-end pb-1">
                  <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={configRow.isRcm}
                      onChange={(e) => updateRow(configRow.id, { isRcm: e.target.checked })}
                      className="accent-[#4c3cce]"
                    />
                    Reverse Charge (RCM)
                  </label>
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={configRow.useCustomTaxable}
                    onChange={(e) =>
                      updateRow(configRow.id, {
                        useCustomTaxable: e.target.checked,
                        customTaxableValue: configRow.customTaxableValue || String(configRow.txValue),
                      })
                    }
                    className="accent-[#4c3cce]"
                  />
                  Override Taxable Value (Sec 15 Custom Valuation)
                </label>
                {configRow.useCustomTaxable && (
                  <input
                    type="number"
                    step="0.01"
                    value={configRow.customTaxableValue}
                    onChange={(e) => updateRow(configRow.id, { customTaxableValue: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                  />
                )}
              </div>
            </div>
            <div className="bg-slate-50 px-4 py-2.5 border-t flex justify-end">
              <button
                type="button"
                onClick={() => setConfigRowId(null)}
                className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===================== CREATE PREFIX SERIES MODAL ===================== */}
      {showNewSeriesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newSeriesName.trim() || !newSeriesPrefix.trim()) return;
              const created: VoucherSeries = {
                id: `ser_${Date.now()}`,
                name: newSeriesName.trim(),
                prefix: newSeriesPrefix.trim().toUpperCase(),
                docType: newSeriesDocType,
              };
              setCustomSeries((prev) => [...prev, created]);
              setSelectedSeriesId(created.id);
              setShowNewSeriesModal(false);
            }}
            className="w-full max-w-sm bg-white rounded-xl shadow-2xl overflow-hidden text-xs"
          >
            <div className="bg-slate-900 text-white px-4 py-3 font-bold">New Invoice Prefix Series</div>
            <div className="p-4 space-y-3">
              <input
                required
                value={newSeriesName}
                onChange={(e) => setNewSeriesName(e.target.value)}
                placeholder="Series Name (e.g. Branch 2 GST)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
              />
              <input
                required
                value={newSeriesPrefix}
                onChange={(e) => setNewSeriesPrefix(e.target.value.toUpperCase())}
                placeholder="Prefix (e.g. INB)"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase"
              />
              <select
                value={newSeriesDocType}
                onChange={(e) => setNewSeriesDocType(e.target.value as VoucherSeries["docType"])}
                className="w-full rounded-lg border border-slate-300 px-3 py-2"
              >
                <option value="TAX_INVOICE">Tax Invoice</option>
                <option value="BILL_OF_SUPPLY">Bill of Supply</option>
                <option value="DELIVERY_CHALLAN">Delivery Challan</option>
                <option value="SELF_INVOICE">Self-Invoice (RCM)</option>
              </select>
            </div>
            <div className="bg-slate-50 px-4 py-2.5 border-t flex justify-end gap-2">
              <button type="button" onClick={() => setShowNewSeriesModal(false)} className="px-3 py-1.5 border rounded-lg">
                Cancel
              </button>
              <button type="submit" className="bg-[#4c3cce] text-white px-4 py-1.5 rounded-lg font-semibold">
                Create Series
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ===================== CREATE LEDGER MODAL ===================== */}
      {showNewLedgerModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form onSubmit={handleSaveLedgerInline} className="w-full max-w-md bg-white rounded-xl shadow-2xl overflow-hidden text-xs">
            <div className="bg-slate-900 text-white px-4 py-3 font-bold">Create GL / Additional Ledger</div>
            <div className="p-4 space-y-3">
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Ledger Name *</label>
                <input
                  required
                  value={newLedgerName}
                  onChange={(e) => setNewLedgerName(e.target.value)}
                  placeholder="e.g. Freight & Forwarding / Packing Charges"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Account Group</label>
                  <select
                    value={newLedgerGroup}
                    onChange={(e) => setNewLedgerGroup(e.target.value as typeof newLedgerGroup)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  >
                    <option value="REVENUE">Income / Revenue</option>
                    <option value="EXPENSE">Expense / Charges</option>
                    <option value="ASSET">Asset / Receivable</option>
                    <option value="LIABILITY">Liability / Payable</option>
                    <option value="EQUITY">Capital / Equity</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Sub-Group</label>
                  <input
                    value={newLedgerSubGroup}
                    onChange={(e) => setNewLedgerSubGroup(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </div>
              </div>
            </div>
            <div className="bg-slate-50 px-4 py-2.5 border-t flex justify-end gap-2">
              <button type="button" onClick={() => setShowNewLedgerModal(null)} className="px-3 py-1.5 border rounded-lg">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="bg-[#4c3cce] text-white px-4 py-1.5 rounded-lg font-semibold">
                Save Ledger
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ===================== CREATE / EDIT PARTY MODAL ===================== */}
      {showNewPartyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form onSubmit={handleCreatePartyInline} className="w-full max-w-lg bg-white rounded-xl shadow-2xl overflow-hidden text-xs">
            <div className="bg-slate-900 text-white px-4 py-3 font-bold flex justify-between">
              <span>{editingPartyId ? "Edit Party Details" : "Create New Party"}</span>
              <button type="button" onClick={() => setShowNewPartyModal(false)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-600 mb-1">Party Name *</label>
                  <input
                    required
                    value={newPartyName}
                    onChange={(e) => setNewPartyName(e.target.value)}
                    placeholder="Customer or Vendor Name"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Party Type</label>
                  <select
                    value={newPartyType}
                    onChange={(e) => setNewPartyType(e.target.value as typeof newPartyType)}
                    className="w-full rounded-lg border border-slate-300 px-2 py-2"
                  >
                    <option value="CUSTOMER">Customer</option>
                    <option value="VENDOR">Supplier</option>
                    <option value="BOTH">Both</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={newPartyPhone}
                  onChange={(e) => setNewPartyPhone(e.target.value)}
                  placeholder="Mobile Number"
                  className="rounded-lg border border-slate-300 px-3 py-2"
                />
                <input
                  type="email"
                  value={newPartyEmail}
                  onChange={(e) => setNewPartyEmail(e.target.value)}
                  placeholder="Email Address"
                  className="rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="flex gap-2">
                <input
                  value={newPartyGstin}
                  onChange={(e) => setNewPartyGstin(e.target.value.toUpperCase())}
                  placeholder="GSTIN (Optional)"
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase"
                />
                <button
                  type="button"
                  onClick={handleFetchPartyByGstin}
                  className="rounded-lg border border-[#4c3cce]/30 bg-indigo-50 px-3 py-2 font-semibold text-[#4c3cce]"
                >
                  Auto-Fetch GSTIN
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input
                  value={newPartyBankName}
                  onChange={(e) => setNewPartyBankName(e.target.value)}
                  placeholder="Bank Name"
                  className="rounded-lg border border-slate-300 px-2.5 py-2"
                />
                <input
                  value={newPartyBankAcc}
                  onChange={(e) => setNewPartyBankAcc(e.target.value)}
                  placeholder="Account No."
                  className="rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
                />
                <input
                  value={newPartyBankIfsc}
                  onChange={(e) => setNewPartyBankIfsc(e.target.value.toUpperCase())}
                  placeholder="IFSC"
                  className="rounded-lg border border-slate-300 px-2.5 py-2 font-mono uppercase"
                />
              </div>
            </div>
            <div className="bg-slate-50 px-4 py-2.5 border-t flex justify-end gap-2">
              <button type="button" onClick={() => setShowNewPartyModal(false)} className="px-3 py-1.5 border rounded-lg">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="bg-[#4c3cce] text-white px-4 py-1.5 rounded-lg font-semibold">
                {editingPartyId ? "Save Changes" : "Save Party"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ===================== CREATE STOCK ITEM MODAL ===================== */}
      {showNewStockItemModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form onSubmit={handleCreateStockItemInline} className="w-full max-w-md bg-white rounded-xl shadow-2xl overflow-hidden text-xs">
            <div className="bg-slate-900 text-white px-4 py-3 font-bold">Create Stock Item</div>
            <div className="p-4 space-y-3">
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Item Name *</label>
                <input
                  required
                  value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                  placeholder="e.g. Car Decoration Light"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-semibold"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={newItemSku}
                  onChange={(e) => setNewItemSku(e.target.value.toUpperCase())}
                  placeholder="SKU (Optional)"
                  className="rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase"
                />
                <select
                  value={newItemUnit}
                  onChange={(e) => setNewItemUnit(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2"
                >
                  <option value="pcs">PCS</option>
                  <option value="NOS">NOS</option>
                  <option value="KGS">KGS</option>
                  <option value="BOX">BOX</option>
                  <option value="MTR">MTR</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={newItemHsn}
                  onChange={(e) => setNewItemHsn(e.target.value)}
                  placeholder="HSN / SAC Code"
                  className="rounded-lg border border-slate-300 px-3 py-2 font-mono"
                />
                <select
                  value={newItemGstRate}
                  onChange={(e) => setNewItemGstRate(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 font-mono"
                >
                  <option value="0">0% GST</option>
                  <option value="5">5% GST</option>
                  <option value="12">12% GST</option>
                  <option value="18">18% GST</option>
                  <option value="28">28% GST</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  step="0.01"
                  value={newItemOpeningQty}
                  onChange={(e) => setNewItemOpeningQty(e.target.value)}
                  placeholder="Opening Stock"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-right font-mono"
                />
                <input
                  type="number"
                  step="0.01"
                  value={newItemRate}
                  onChange={(e) => setNewItemRate(e.target.value)}
                  placeholder="Rate / Cost (₹)"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-right font-mono"
                />
              </div>
            </div>
            <div className="bg-slate-50 px-4 py-2.5 border-t flex justify-end gap-2">
              <button type="button" onClick={() => setShowNewStockItemModal(false)} className="px-3 py-1.5 border rounded-lg">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="bg-[#4c3cce] text-white px-4 py-1.5 rounded-lg font-semibold">
                Save Item
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
