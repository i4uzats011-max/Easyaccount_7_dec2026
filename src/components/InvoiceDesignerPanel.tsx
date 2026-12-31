"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Download,
  FileText,
  ImagePlus,
  Layout,
  Palette,
  QrCode,
  Save,
  ScanLine,
  Sparkles,
  Truck,
} from "lucide-react";
import type { Entity } from "@/db/schema";
import { EwayBillPreview } from "@/components/EwayBillPreview";
import { InvoiceLivePreview } from "@/components/InvoiceLivePreview";
import {
  parseEntityFeatures,
  type EwayBillPrintFormat,
  type InvoiceBackgroundTheme,
  type InvoiceBorderStyle,
  type InvoiceFormatConfig,
  type QrSlotPosition,
} from "@/lib/features";
import { downloadEwayBillPdf, type EwayBillPdfData } from "@/lib/eway-pdf";
import {
  downloadBeautifulInvoicePdf,
  getInvoiceTemplate,
  INVOICE_TEMPLATE_CATALOG,
  type PdfInvoiceData,
} from "@/lib/invoice-pdf";
import {
  decodeUniversalQrFromFile,
  extractNanoIdFromQrOrUrl,
  parseUniversalInvoiceQrPayload,
  type ParsedUniversalQrInvoice,
} from "@/lib/invoice-qr";
import { generatePreviewNanoId } from "@/lib/nanoid";

interface InvoiceDesignerPanelProps {
  tenantId: string;
  entities: Entity[];
  selectedEntityId: string;
  onSelectEntityId: (id: string) => void;
  onReloadWorkspace: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

type DesignerTab = "TEMPLATES" | "STYLE" | "QR_SUITE" | "BRAND" | "EWAY" | "QR_TEST";

const QR_POS_OPTIONS: Array<{ value: QrSlotPosition; label: string }> = [
  { value: "TOP_LEFT", label: "Top Left" },
  { value: "TOP_RIGHT", label: "Top Right" },
  { value: "FOOTER_LEFT", label: "Footer Left" },
  { value: "FOOTER_CENTER", label: "Footer Center" },
  { value: "FOOTER_RIGHT", label: "Footer Right" },
];

const BG_THEMES: Array<{ value: InvoiceBackgroundTheme; label: string; desc: string }> = [
  { value: "clean_white", label: "Clean White (Ink Saver)", desc: "Crisp white A4 surface" },
  { value: "tinted_frame", label: "Tinted Frame Card", desc: "Soft accent outer frame, white body" },
  { value: "ornate_corner_frame", label: "Ornate Classic Frame", desc: "Pairs with decorative corner borders" },
  { value: "subtle_watermark", label: "Diagonal Watermark", desc: "Faint company name/logo behind items" },
  { value: "ruled_ledger", label: "Ruled Bill Book Lines", desc: "Traditional horizontal ledger rules" },
  { value: "custom_image", label: "Custom BG / Letterhead", desc: "Upload your own subtle PNG/JPG backdrop" },
];

const BORDER_STYLES: Array<{ value: InvoiceBorderStyle; label: string }> = [
  { value: "none", label: "None (Borderless)" },
  { value: "thin_solid", label: "Thin Solid Frame" },
  { value: "double_frame", label: "Royal Double Frame" },
  { value: "ornate_gold", label: "Ornate Corner Flourish" },
  { value: "corner_brackets", label: "Modern Corner Brackets" },
  { value: "classic_grid", label: "Thick Industrial Grid" },
];

const SAMPLE_IRN = "9a4f8d2c7e1b5064982f10ca4d8b3e27f6a1c5d9024b8e31a7c6f9d0e2b45812";

export function InvoiceDesignerPanel({
  tenantId,
  entities,
  selectedEntityId,
  onSelectEntityId,
  onReloadWorkspace,
  onStatus,
  onError,
}: InvoiceDesignerPanelProps) {
  const currentEntity = useMemo(
    () => entities.find((e) => e.id === selectedEntityId) ?? entities[0] ?? null,
    [entities, selectedEntityId]
  );
  const currentFlags = useMemo(
    () => parseEntityFeatures(currentEntity?.feature_flags, currentEntity?.is_gst_registered),
    [currentEntity]
  );
  const cfg = currentFlags.invoiceFormatConfig ?? {};

  const [tab, setTab] = useState<DesignerTab>("TEMPLATES");
  const [industryFilter, setIndustryFilter] = useState("All Industries");
  const [busy, setBusy] = useState(false);

  // Template & Colors & BG & Borders
  const [selectedTemplateId, setSelectedTemplateId] = useState(cfg.defaultTemplateId || "ornate_gold_mybill");
  const [accentHex, setAccentHex] = useState(cfg.accentHex || "");
  const [darkHex, setDarkHex] = useState(cfg.darkHex || "");
  const [softBgHex, setSoftBgHex] = useState(cfg.softBgHex || "");
  const [pageBgHex, setPageBgHex] = useState(cfg.pageBgHex || "");
  const [borderColorHex, setBorderColorHex] = useState(cfg.borderColorHex || "");
  const [backgroundTheme, setBackgroundTheme] = useState<InvoiceBackgroundTheme>(cfg.backgroundTheme || "ornate_corner_frame");
  const [bgImageDataUrl, setBgImageDataUrl] = useState(cfg.backgroundImageDataUrl || "");
  const [bgImageOpacity, setBgImageOpacity] = useState(cfg.backgroundImageOpacity ?? 0.12);
  const [watermarkText, setWatermarkText] = useState(cfg.watermarkText || "");
  const [watermarkOpacity, setWatermarkOpacity] = useState(cfg.watermarkOpacity ?? 0.08);
  const [watermarkUseLogo, setWatermarkUseLogo] = useState(Boolean(cfg.watermarkUseLogo));
  const [borderStyle, setBorderStyle] = useState<InvoiceBorderStyle>(cfg.borderStyle || "ornate_gold");

  // Brand, Logo, Signature, Bank, Copy Badge & Text
  const [logoDataUrl, setLogoDataUrl] = useState(currentFlags.logoDataUrl || cfg.logoDataUrl || "");
  const [showLogo, setShowLogo] = useState(cfg.showLogo !== false);
  const [logoPosition, setLogoPosition] = useState<"LEFT" | "CENTER" | "RIGHT">(cfg.logoPosition || "LEFT");
  const [logoSizePx, setLogoSizePx] = useState(cfg.logoSizePx ?? 64);
  const [signatureDataUrl, setSignatureDataUrl] = useState(currentFlags.signatureDataUrl || "");
  const [showHsnSummary, setShowHsnSummary] = useState(cfg.showHsnSummary ?? true);
  const [showBankDetails, setShowBankDetails] = useState(cfg.showBankDetails ?? true);
  const [showSignature, setShowSignature] = useState(cfg.showSignature ?? true);
  const [showBalanceLines, setShowBalanceLines] = useState(cfg.showBalanceLines ?? true);
  const [showReverseChargeLine, setShowReverseChargeLine] = useState(cfg.showReverseChargeLine ?? false);
  const [headerSubTitle, setHeaderSubTitle] = useState(cfg.headerSubTitle || "TAX INVOICE");
  const [copyBadge, setCopyBadge] = useState(cfg.copyBadge || "ORIGINAL FOR RECIPIENT");
  const [footerDeclaration, setFooterDeclaration] = useState(
    cfg.footerDeclaration ||
      "We declare that this invoice shows the actual price of the goods/services described and that all particulars are true and correct."
  );
  const [companyTagline, setCompanyTagline] = useState(cfg.companyTagline || "");
  const [companyPhone, setCompanyPhone] = useState(cfg.companyPhone || "");
  const [companyEmail, setCompanyEmail] = useState(cfg.companyEmail || "");
  const [companyWebsite, setCompanyWebsite] = useState(cfg.companyWebsite || "");
  const [companyUdyamNo, setCompanyUdyamNo] = useState(cfg.companyUdyamNo || "");
  const [companyPan, setCompanyPan] = useState(cfg.companyPan || currentEntity?.pan_number || "");
  const [bankHolderName, setBankHolderName] = useState(cfg.bankHolderName || currentEntity?.name || "");
  const [bankName, setBankName] = useState(cfg.bankName || "");
  const [bankAccountNo, setBankAccountNo] = useState(cfg.bankAccountNo || "");
  const [bankIfsc, setBankIfsc] = useState(cfg.bankIfsc || "");
  const [bankBranch, setBankBranch] = useState(cfg.bankBranch || "");

  // 4-QR Suite
  const [showQrEinvoice, setShowQrEinvoice] = useState(cfg.showQrEinvoice ?? true);
  const [showQrEway, setShowQrEway] = useState(cfg.showQrEway ?? true);
  const [showQrPayment, setShowQrPayment] = useState(cfg.showQrPayment ?? true);
  const [showQrCompanyInfo, setShowQrCompanyInfo] = useState(cfg.showQrCompanyInfo ?? true);
  const [qrPosEinvoice, setQrPosEinvoice] = useState<QrSlotPosition>(cfg.qrPosEinvoice || "TOP_RIGHT");
  const [qrPosEway, setQrPosEway] = useState<QrSlotPosition>(cfg.qrPosEway || "FOOTER_LEFT");
  const [qrPosPayment, setQrPosPayment] = useState<QrSlotPosition>(cfg.qrPosPayment || "FOOTER_CENTER");
  const [qrPosCompanyInfo, setQrPosCompanyInfo] = useState<QrSlotPosition>(cfg.qrPosCompanyInfo || "FOOTER_RIGHT");
  const [qrSizeMm, setQrSizeMm] = useState(cfg.qrSizeMm ?? 20);
  const [upiId, setUpiId] = useState(cfg.upiId || "");
  const [upiPayeeName, setUpiPayeeName] = useState(cfg.upiPayeeName || currentEntity?.name || "");
  const [upiLockInvoiceAmount, setUpiLockInvoiceAmount] = useState(cfg.upiLockInvoiceAmount !== false);
  const [upiNotePrefix, setUpiNotePrefix] = useState(cfg.upiNotePrefix || "Inv");
  const [companyQrMode, setCompanyQrMode] = useState<"smart_public_url" | "erp_json">(cfg.companyQrMode || "smart_public_url");
  const [publicShareBaseUrl, setPublicShareBaseUrl] = useState(
    cfg.publicShareBaseUrl || (typeof window !== "undefined" ? window.location.origin : "")
  );
  const [companyQrIncludeContact, setCompanyQrIncludeContact] = useState(cfg.companyQrIncludeContact !== false);
  const [companyQrIncludeBank, setCompanyQrIncludeBank] = useState(cfg.companyQrIncludeBank !== false);
  const [companyQrIncludeUpi, setCompanyQrIncludeUpi] = useState(cfg.companyQrIncludeUpi !== false);
  const [companyQrIncludeItems, setCompanyQrIncludeItems] = useState(cfg.companyQrIncludeItems !== false);

  // E-Way Bill format
  const [defaultEwayFormat, setDefaultEwayFormat] = useState<EwayBillPrintFormat>(cfg.defaultEwayFormat || "nic_portal");

  // Smart QR Auto-Import Tester
  const [qrTestInput, setQrTestInput] = useState("");
  const [qrTestParsed, setQrTestParsed] = useState<ParsedUniversalQrInvoice | null>(null);
  const [qrTestRawFound, setQrTestRawFound] = useState<string[]>([]);
  const [qrTestSource, setQrTestSource] = useState("");

  // Sync state when switching companies
  useEffect(() => {
    const f = parseEntityFeatures(currentEntity?.feature_flags, currentEntity?.is_gst_registered);
    const c = f.invoiceFormatConfig ?? {};
    queueMicrotask(() => {
      setSelectedTemplateId(c.defaultTemplateId || "ornate_gold_mybill");
      setAccentHex(c.accentHex || "");
      setDarkHex(c.darkHex || "");
      setSoftBgHex(c.softBgHex || "");
      setPageBgHex(c.pageBgHex || "");
      setBorderColorHex(c.borderColorHex || "");
      setBackgroundTheme(c.backgroundTheme || "ornate_corner_frame");
      setBgImageDataUrl(c.backgroundImageDataUrl || "");
      setBgImageOpacity(c.backgroundImageOpacity ?? 0.12);
      setWatermarkText(c.watermarkText || "");
      setWatermarkOpacity(c.watermarkOpacity ?? 0.08);
      setWatermarkUseLogo(Boolean(c.watermarkUseLogo));
      setBorderStyle(c.borderStyle || "ornate_gold");
      setLogoDataUrl(f.logoDataUrl || c.logoDataUrl || "");
      setShowLogo(c.showLogo !== false);
      setLogoPosition(c.logoPosition || "LEFT");
      setLogoSizePx(c.logoSizePx ?? 64);
      setSignatureDataUrl(f.signatureDataUrl || "");
      setShowHsnSummary(c.showHsnSummary ?? true);
      setShowBankDetails(c.showBankDetails ?? true);
      setShowSignature(c.showSignature ?? true);
      setShowBalanceLines(c.showBalanceLines ?? true);
      setShowReverseChargeLine(c.showReverseChargeLine ?? false);
      setHeaderSubTitle(c.headerSubTitle || "TAX INVOICE");
      setCopyBadge(c.copyBadge || "ORIGINAL FOR RECIPIENT");
      setFooterDeclaration(
        c.footerDeclaration ||
          "We declare that this invoice shows the actual price of the goods/services described and that all particulars are true and correct."
      );
      setCompanyTagline(c.companyTagline || "");
      setCompanyPhone(c.companyPhone || "");
      setCompanyEmail(c.companyEmail || "");
      setCompanyWebsite(c.companyWebsite || "");
      setCompanyUdyamNo(c.companyUdyamNo || "");
      setCompanyPan(c.companyPan || currentEntity?.pan_number || "");
      setBankHolderName(c.bankHolderName || currentEntity?.name || "");
      setBankName(c.bankName || "");
      setBankAccountNo(c.bankAccountNo || "");
      setBankIfsc(c.bankIfsc || "");
      setBankBranch(c.bankBranch || "");
      setShowQrEinvoice(c.showQrEinvoice ?? true);
      setShowQrEway(c.showQrEway ?? true);
      setShowQrPayment(c.showQrPayment ?? true);
      setShowQrCompanyInfo(c.showQrCompanyInfo ?? true);
      setQrPosEinvoice(c.qrPosEinvoice || "TOP_RIGHT");
      setQrPosEway(c.qrPosEway || "FOOTER_LEFT");
      setQrPosPayment(c.qrPosPayment || "FOOTER_CENTER");
      setQrPosCompanyInfo(c.qrPosCompanyInfo || "FOOTER_RIGHT");
      setQrSizeMm(c.qrSizeMm ?? 20);
      setUpiId(c.upiId || "");
      setUpiPayeeName(c.upiPayeeName || currentEntity?.name || "");
      setUpiLockInvoiceAmount(c.upiLockInvoiceAmount !== false);
      setUpiNotePrefix(c.upiNotePrefix || "Inv");
      setCompanyQrMode(c.companyQrMode || "smart_public_url");
      setPublicShareBaseUrl(c.publicShareBaseUrl || (typeof window !== "undefined" ? window.location.origin : ""));
      setCompanyQrIncludeContact(c.companyQrIncludeContact !== false);
      setCompanyQrIncludeBank(c.companyQrIncludeBank !== false);
      setCompanyQrIncludeUpi(c.companyQrIncludeUpi !== false);
      setCompanyQrIncludeItems(c.companyQrIncludeItems !== false);
      setDefaultEwayFormat(c.defaultEwayFormat || "nic_portal");
    });
  }, [currentEntity?.id, currentEntity?.feature_flags, currentEntity?.is_gst_registered, currentEntity?.pan_number, currentEntity?.name]);

  const sampleUlid = useMemo(() => generatePreviewNanoId(), []);

  const industries = useMemo(
    () => ["All Industries", ...Array.from(new Set(INVOICE_TEMPLATE_CATALOG.map((t) => t.industry)))],
    []
  );
  const visibleTemplates = useMemo(
    () => INVOICE_TEMPLATE_CATALOG.filter((t) => industryFilter === "All Industries" || t.industry === industryFilter),
    [industryFilter]
  );

  const activeTemplate = getInvoiceTemplate(selectedTemplateId);

  function compressImageUpload(file: File, maxDim: number, onReady: (url: string) => void) {
    if (file.size > 4 * 1024 * 1024) {
      onError("Image must be under 4 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const png = canvas.toDataURL("image/png");
        onReady(png.length <= 450_000 ? png : canvas.toDataURL("image/jpeg", 0.78));
      };
      img.onerror = () => onError("Could not decode image file. Please try another PNG/JPEG/WebP.");
      img.src = String(reader.result || "");
    };
    reader.onerror = () => onError("Failed to read uploaded image file.");
    reader.readAsDataURL(file);
  }

  function buildSampleInvoiceData(): PdfInvoiceData {
    return {
      format: selectedTemplateId,
      docTitle: headerSubTitle || "TAX INVOICE",
      copyBadge,
      invoiceNumber: "INV-2026-001",
      invoiceDate: "2026-12-27",
      dueDate: "2027-01-26",
      sellerName: currentEntity?.name || "Your Business Enterprise",
      sellerCode: currentEntity?.company_code || "HQ",
      sellerTagline: companyTagline || "Quality Products & Reliable Service",
      sellerAddress: currentEntity?.address || "Plot 42, Industrial Area Phase II, New Delhi - 110020",
      sellerGstin: currentEntity?.gstin || "07AAACA0000A1Z5",
      sellerPan: companyPan || currentEntity?.pan_number || "AAACA0000A",
      sellerPincode: currentEntity?.pincode || "110020",
      sellerPhone: companyPhone || "9800000000",
      sellerEmail: companyEmail || "billing@example.com",
      sellerWebsite: companyWebsite || "www.example.com",
      sellerUdyamNo: companyUdyamNo || "",
      isGstActive: currentEntity?.is_gst_registered ?? true,
      isRcm: false,
      partyName: "Sample Buyer Pvt Ltd",
      partyGstin: "06AAACB0000B1Z5",
      partyAddress: "Sector 18, Gurugram, Haryana - 122015",
      placeOfSupply: "06-Haryana",
      isInterState: true,
      items: [
        { name: "Industrial Control Unit Model-X", hsnCode: "85371000", qty: 2, unit: "NOS", rate: 25000, gstPct: 18, taxable: 50000, taxAmt: 9000, total: 59000 },
        { name: "Heavy Duty Packaging Roll", hsnCode: "39239090", qty: 10, unit: "KGS", rate: 150, gstPct: 18, taxable: 1500, taxAmt: 270, total: 1770 },
      ],
      additionalLedgers: [],
      subtotal: 51500,
      cgstTotal: 0,
      sgstTotal: 0,
      igstTotal: 9270,
      roundOff: 0,
      grandTotal: 60770,
      receivedAmount: 10000,
      previousBalance: 0,
      amountInWords: "Rupees Sixty Thousand Seven Hundred Seventy Only",
      vehicleNo: "DL01AB1234",
      ewayBillNo: "701698000001",
      ewayDate: "27/12/2026 10:30 AM",
      ewayValidUntil: "28/12/2026",
      distanceKm: 42,
      irnNo: SAMPLE_IRN,
      irnAckNo: "142610980000123",
      irnAckDate: "27-12-2026 10:32:00",
      publicShareId: sampleUlid,
      publicShareBaseUrl: publicShareBaseUrl || (typeof window !== "undefined" ? window.location.origin : ""),
      bankHolderName: bankHolderName || currentEntity?.name || "Your Business Enterprise",
      bankName: bankName || "HDFC Bank",
      bankAccountNo: bankAccountNo || "50200012345678",
      bankIfsc: bankIfsc || "HDFC0000042",
      bankBranch: bankBranch || "Connaught Place",
      terms: footerDeclaration,
      headerSubTitle,
      footerDeclaration,
      logoDataUrl: logoDataUrl || undefined,
      showLogo,
      logoPosition,
      logoSizePx,
      signatureDataUrl: showSignature ? signatureDataUrl : undefined,
      showHsnSummary,
      showBankDetails,
      showSignature,
      showBalanceLines,
      showReverseChargeLine,
      accentHex: accentHex || undefined,
      darkHex: darkHex || undefined,
      softBgHex: softBgHex || undefined,
      pageBgHex: pageBgHex || undefined,
      borderColorHex: borderColorHex || undefined,
      backgroundTheme,
      backgroundImageDataUrl: bgImageDataUrl || undefined,
      backgroundImageOpacity: bgImageOpacity,
      watermarkText: watermarkText || undefined,
      watermarkOpacity,
      watermarkUseLogo,
      borderStyle,
      showQrEinvoice,
      showQrEway,
      showQrPayment,
      showQrCompanyInfo,
      qrPosEinvoice,
      qrPosEway,
      qrPosPayment,
      qrPosCompanyInfo,
      qrSizeMm,
      upiId: upiId || "merchant@okaxis",
      upiPayeeName: upiPayeeName || currentEntity?.name || "Your Business",
      upiLockInvoiceAmount,
      upiNotePrefix,
      companyQrIncludeContact,
      companyQrIncludeBank,
      companyQrIncludeUpi,
      companyQrIncludeItems,
      companyQrMode,
    };
  }

  function buildSampleEwayData(): EwayBillPdfData {
    return {
      format: defaultEwayFormat,
      ewayBillNo: "701698000001",
      ewayDate: "27/12/2026 10:30 AM",
      generatedBy: `${currentEntity?.gstin || "07AAACA0000A1Z5"} - ${currentEntity?.name || "Your Business"}`,
      validFrom: "27/12/2026 10:30 AM",
      validUntil: "28/12/2026",
      distanceKm: 42,
      portal: "1",
      supplyType: "Outward - Supply",
      transactionType: "Regular",
      docType: "Tax Invoice",
      docNo: "INV-2026-001",
      docDate: "27/12/2026",
      supplierGstin: currentEntity?.gstin || "07AAACA0000A1Z5",
      supplierName: currentEntity?.name || "Your Business Enterprise",
      supplierState: "Delhi",
      dispatchFromAddress: currentEntity?.address || "Plot 42, Industrial Area, New Delhi - 110020",
      dispatchPlace: "New Delhi",
      dispatchPincode: currentEntity?.pincode || "110020",
      recipientGstin: "06AAACB0000B1Z5",
      recipientName: "Sample Buyer Pvt Ltd",
      recipientState: "Haryana",
      shipToAddress: "Sector 18, Gurugram, Haryana - 122015",
      deliveryPlace: "Gurugram",
      deliveryPincode: "122015",
      taxableValue: 51500,
      cgstAmt: 0,
      sgstAmt: 0,
      igstAmt: 9270,
      cessAmt: 0,
      otherAmt: 0,
      totalValue: 60770,
      mainHsnCode: "85371000",
      mainHsnDesc: "Industrial Control Unit",
      items: [
        { hsnCode: "85371000", name: "Industrial Control Unit Model-X", qty: 2, unit: "NOS", taxableAmount: 50000, cgstRate: 0, sgstRate: 0, igstRate: 18 },
        { hsnCode: "39239090", name: "Heavy Duty Packaging Roll", qty: 10, unit: "KGS", taxableAmount: 1500, cgstRate: 0, sgstRate: 0, igstRate: 18 },
      ],
      transporterId: "",
      transporterName: "",
      mode: "Road",
      vehicleNo: "DL01AB1234",
      enteredDate: "27/12/2026 10:30 AM",
      enteredBy: currentEntity?.gstin || "07AAACA0000A1Z5",
    };
  }

  async function handleSaveDesign() {
    if (!currentEntity) return;
    const trimmedShareUrl = publicShareBaseUrl.trim();
    if (trimmedShareUrl && !/^https?:\/\//i.test(trimmedShareUrl)) {
      onError("Public Share Base URL must start with https:// or http:// (or leave blank).");
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const nextConfig: InvoiceFormatConfig = {
        defaultTemplateId: selectedTemplateId,
        showHsnSummary,
        showBankDetails,
        showSignature,
        showLogo,
        showBalanceLines,
        showReverseChargeLine,
        headerSubTitle: headerSubTitle.trim(),
        copyBadge: copyBadge.trim(),
        footerDeclaration: footerDeclaration.trim(),
        logoDataUrl,
        logoPosition,
        logoSizePx,
        accentHex: accentHex.trim(),
        darkHex: darkHex.trim(),
        softBgHex: softBgHex.trim(),
        pageBgHex: pageBgHex.trim(),
        borderColorHex: borderColorHex.trim(),
        backgroundTheme,
        backgroundImageDataUrl: bgImageDataUrl,
        backgroundImageOpacity: bgImageOpacity,
        watermarkText: watermarkText.trim(),
        watermarkOpacity,
        watermarkUseLogo,
        borderStyle,
        companyTagline: companyTagline.trim(),
        companyPhone: companyPhone.trim(),
        companyEmail: companyEmail.trim(),
        companyWebsite: companyWebsite.trim(),
        companyUdyamNo: companyUdyamNo.trim(),
        companyPan: companyPan.trim().toUpperCase(),
        bankHolderName: bankHolderName.trim(),
        bankName: bankName.trim(),
        bankAccountNo: bankAccountNo.trim(),
        bankIfsc: bankIfsc.trim().toUpperCase(),
        bankBranch: bankBranch.trim(),
        showQrEinvoice,
        showQrEway,
        showQrPayment,
        showQrCompanyInfo,
        qrPosEinvoice,
        qrPosEway,
        qrPosPayment,
        qrPosCompanyInfo,
        qrSizeMm,
        upiId: upiId.trim(),
        upiPayeeName: upiPayeeName.trim(),
        upiLockInvoiceAmount,
        upiNotePrefix: upiNotePrefix.trim(),
        companyQrIncludeContact,
        companyQrIncludeBank,
        companyQrIncludeUpi,
        companyQrIncludeItems,
        companyQrMode,
        publicShareBaseUrl: publicShareBaseUrl.trim(),
        defaultEwayFormat,
      };
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: currentEntity.id,
          featureFlags: {
            ...currentFlags,
            logoDataUrl,
            signatureDataUrl,
            invoiceFormatConfig: nextConfig,
          },
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to save invoice design");
      await onReloadWorkspace();
      onStatus(`Saved "${activeTemplate.name}" + BG/Borders + 4-QR Suite + E-Way Format for ${currentEntity.company_code} ✓`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleQrFileTest(file: File) {
    setQrTestParsed(null);
    setQrTestRawFound([]);
    setQrTestSource("");
    try {
      const res = await decodeUniversalQrFromFile(file);
      setQrTestParsed(res.parsed);
      setQrTestRawFound(res.allQrTexts);
      setQrTestSource(res.source);
      if (res.parsed) {
        onStatus(`Decoded MYACC1 QR from ${res.source}: ${res.parsed.company.name} — Inv ${res.parsed.invoice.invoiceNumber} (${res.parsed.items.length} items) ✓`);
      } else if (res.allQrTexts.length > 0) {
        onStatus(`Found ${res.allQrTexts.length} QR code(s) (${res.source}) — inspect below.`);
      } else {
        onError("No MYACC1 or readable QR code detected in this file.");
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "QR decode failed");
    }
  }

  function handleQrTextTest() {
    const parsed = parseUniversalInvoiceQrPayload(qrTestInput);
    const nid = extractNanoIdFromQrOrUrl(qrTestInput);
    setQrTestParsed(parsed);
    setQrTestRawFound(nid ? [`ULID Link ID: ${nid}`] : qrTestInput.trim() ? [qrTestInput.trim()] : []);
    setQrTestSource(parsed ? "TEXT_MYACC1" : nid ? "ULID_URL" : "NONE");
  }

  const sampleData = useMemo(() => buildSampleInvoiceData(), [
    selectedTemplateId, headerSubTitle, copyBadge, currentEntity, companyTagline, companyPan, companyPhone, companyEmail,
    companyWebsite, companyUdyamNo, sampleUlid, publicShareBaseUrl, bankHolderName, bankName, bankAccountNo, bankIfsc,
    bankBranch, footerDeclaration, logoDataUrl, showLogo, logoPosition, logoSizePx, signatureDataUrl, showHsnSummary,
    showBankDetails, showSignature, showBalanceLines, showReverseChargeLine, accentHex, darkHex, softBgHex, pageBgHex,
    borderColorHex, backgroundTheme, bgImageDataUrl, bgImageOpacity, watermarkText, watermarkOpacity, watermarkUseLogo,
    borderStyle, showQrEinvoice, showQrEway, showQrPayment, showQrCompanyInfo, qrPosEinvoice, qrPosEway, qrPosPayment,
    qrPosCompanyInfo, qrSizeMm, upiId, upiPayeeName, upiLockInvoiceAmount, upiNotePrefix, companyQrIncludeContact,
    companyQrIncludeBank, companyQrIncludeUpi, companyQrIncludeItems, companyQrMode,
  ]);

  const sampleEwayData = useMemo(() => buildSampleEwayData(), [defaultEwayFormat, currentEntity]);

  const TABS: Array<{ id: DesignerTab; label: string; icon: React.ReactNode }> = [
    { id: "TEMPLATES", label: "Templates", icon: <Layout className="h-3.5 w-3.5" /> },
    { id: "STYLE", label: "BG & Borders", icon: <Palette className="h-3.5 w-3.5" /> },
    { id: "QR_SUITE", label: "4-QR Codes", icon: <QrCode className="h-3.5 w-3.5" /> },
    { id: "BRAND", label: "Logo & Bank", icon: <ImagePlus className="h-3.5 w-3.5" /> },
    { id: "EWAY", label: "E-Way Format", icon: <Truck className="h-3.5 w-3.5" /> },
    { id: "QR_TEST", label: "QR Import Test", icon: <ScanLine className="h-3.5 w-3.5" /> },
  ];

  return (
    <div className="space-y-4">
      {/* Header Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#4c3cce]" />
            Complete Invoice, Theme, 4-QR &amp; E-Way Bill Designer
          </h2>
          <p className="text-xs text-slate-500">
            {INVOICE_TEMPLATE_CATALOG.length} Industry Designs • Background Themes &amp; Borders • Custom-Positioned 4-QR Suite (ULID Public Download + UPI + IRN + EWB) • NIC E-Way Bill Formats
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={currentEntity?.id || ""}
            onChange={(e) => onSelectEntityId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-semibold text-slate-800"
          >
            {entities.map((e) => (
              <option key={e.id} value={e.id}>
                {e.company_code} — {e.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void downloadBeautifulInvoicePdf(sampleData)}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce] hover:bg-indigo-100"
          >
            <Download className="h-3.5 w-3.5" /> Test Invoice PDF
          </button>
          <button
            type="button"
            onClick={() => void downloadEwayBillPdf(sampleEwayData)}
            className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 font-semibold text-amber-900 hover:bg-amber-100"
          >
            <Truck className="h-3.5 w-3.5" /> Test E-Way PDF
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSaveDesign()}
            className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3.5 py-1.5 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" /> {busy ? "Saving..." : "Save Default Design"}
          </button>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="flex flex-wrap gap-1.5">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold border transition ${
              tab === t.id
                ? "bg-[#4c3cce] text-white border-[#4c3cce] shadow-sm"
                : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
            }`}
          >
            {t.icon} {t.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left Controls */}
        <div className="lg:col-span-5 space-y-4 text-xs">
          {tab === "TEMPLATES" && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-bold text-slate-900">Industry Templates ({visibleTemplates.length})</span>
                <select
                  value={industryFilter}
                  onChange={(e) => setIndustryFilter(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 text-[11px] font-semibold"
                >
                  {industries.map((ind) => (
                    <option key={ind} value={ind}>{ind}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-[540px] overflow-y-auto pr-1">
                {visibleTemplates.map((tpl) => {
                  const active = tpl.id === selectedTemplateId;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => {
                        setSelectedTemplateId(tpl.id);
                        setAccentHex("");
                        setDarkHex("");
                        setSoftBgHex("");
                        setBorderColorHex("");
                        if (tpl.defaultBorderStyle) setBorderStyle(tpl.defaultBorderStyle);
                        if (tpl.defaultBackgroundTheme) setBackgroundTheme(tpl.defaultBackgroundTheme);
                      }}
                      className={`rounded-xl border p-2.5 text-left transition flex flex-col gap-1.5 ${
                        active
                          ? "border-[#4c3cce] bg-indigo-50/70 ring-1 ring-[#4c3cce]"
                          : "border-slate-200 hover:border-slate-300 bg-white"
                      }`}
                    >
                      <div className="flex items-center justify-between w-full">
                        <div className="flex items-center gap-1">
                          <span className="h-3.5 w-6 rounded-sm" style={{ backgroundColor: `rgb(${tpl.accentRgb.join(",")})` }} />
                          <span className="h-3.5 w-3 rounded-sm border border-slate-200" style={{ backgroundColor: `rgb(${tpl.softBgRgb.join(",")})` }} />
                        </div>
                        <span className="flex items-center gap-1 text-[9.5px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                          {tpl.badge} {active && <Check className="h-3 w-3 text-[#4c3cce]" />}
                        </span>
                      </div>
                      <div className="font-bold text-slate-900 text-[11px]">{tpl.name}</div>
                      <div className="text-[10px] text-slate-500">
                        {({
                          mybillbook_ornate: "Ornate Classic",
                          billbook_grid: "GST Bill Book",
                          tally_prime: "Tally Prime Grid",
                          tally_prime_exact: "TallyPrime Exact (As-Is Sec 31)",
                          tally_boxed: "Classic Boxed",
                          sidebar_accent: "Sidebar Accent",
                          minimal_clean: "Minimal Clean",
                          export_customs: "Export / Customs",
                          thermal_pos: "80mm Thermal",
                          banner: "Modern Banner",
                        } as Record<string, string>)[tpl.layoutStyle] || tpl.layoutStyle.replaceAll("_", " ")} • {tpl.industry}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {tab === "STYLE" && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-4">
              <div className="font-bold text-slate-900">Colors &amp; Brand Coding</div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {[
                  ["Accent", accentHex || "#4c3cce", setAccentHex],
                  ["Dark Text", darkHex || "#1e293b", setDarkHex],
                  ["Table Tint", softBgHex || "#eef2ff", setSoftBgHex],
                  ["Page BG", pageBgHex || "#ffffff", setPageBgHex],
                  ["Border Color", borderColorHex || "#c9a84c", setBorderColorHex],
                ].map(([label, val, setter]) => (
                  <label key={String(label)} className="space-y-1">
                    <span className="text-[10.5px] font-semibold text-slate-600">{String(label)}</span>
                    <input
                      type="color"
                      value={String(val)}
                      onChange={(e) => (setter as (v: string) => void)(e.target.value)}
                      className="h-8 w-full rounded border border-slate-300 bg-white cursor-pointer"
                    />
                  </label>
                ))}
                <button
                  type="button"
                  onClick={() => { setAccentHex(""); setDarkHex(""); setSoftBgHex(""); setPageBgHex(""); setBorderColorHex(""); }}
                  className="self-end h-8 rounded border border-slate-300 text-[10.5px] font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Reset Colors
                </button>
              </div>

              <div className="space-y-2 border-t pt-3">
                <div className="font-bold text-slate-900">Background Theme</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  {BG_THEMES.map((b) => (
                    <button
                      key={b.value}
                      type="button"
                      onClick={() => setBackgroundTheme(b.value)}
                      className={`rounded-lg border p-2 text-left ${
                        backgroundTheme === b.value ? "border-[#4c3cce] bg-indigo-50" : "border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      <div className="font-bold text-[11px]">{b.label}</div>
                      <div className="text-[10px] text-slate-500">{b.desc}</div>
                    </button>
                  ))}
                </div>
                {backgroundTheme === "custom_image" && (
                  <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-2.5 space-y-2">
                    <div className="flex items-center gap-2">
                      <label className="cursor-pointer rounded bg-[#4c3cce] px-3 py-1.5 text-white font-semibold">
                        Upload Background Image
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) compressImageUpload(f, 1200, setBgImageDataUrl);
                          }}
                        />
                      </label>
                      {bgImageDataUrl && (
                        <button type="button" onClick={() => setBgImageDataUrl("")} className="text-rose-600 font-semibold">
                          Remove
                        </button>
                      )}
                    </div>
                    <label className="block">
                      <span className="text-[10.5px] font-semibold">Backdrop Opacity: {Math.round(bgImageOpacity * 100)}%</span>
                      <input
                        type="range"
                        min={0.04}
                        max={0.38}
                        step={0.02}
                        value={bgImageOpacity}
                        onChange={(e) => setBgImageOpacity(Number(e.target.value))}
                        className="w-full"
                      />
                    </label>
                  </div>
                )}
              </div>

              <div className="space-y-2 border-t pt-3">
                <div className="font-bold text-slate-900">Industry Border Style</div>
                <div className="grid grid-cols-2 gap-1.5">
                  {BORDER_STYLES.map((bs) => (
                    <button
                      key={bs.value}
                      type="button"
                      onClick={() => setBorderStyle(bs.value)}
                      className={`rounded-lg border px-2.5 py-1.5 text-left font-semibold text-[11px] ${
                        borderStyle === bs.value ? "border-[#4c3cce] bg-indigo-50 text-[#4c3cce]" : "border-slate-200 text-slate-700"
                      }`}
                    >
                      {bs.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2 border-t pt-3">
                <div className="font-bold text-slate-900">Watermark Settings</div>
                <input
                  value={watermarkText}
                  onChange={(e) => setWatermarkText(e.target.value)}
                  placeholder="Optional watermark text (e.g. ORIGINAL or Company Name)"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                />
                <div className="flex items-center justify-between gap-3">
                  <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                    <input type="checkbox" checked={watermarkUseLogo} onChange={(e) => setWatermarkUseLogo(e.target.checked)} />
                    Use Logo as Watermark
                  </label>
                  <label className="flex items-center gap-2 text-[10.5px]">
                    Opacity {Math.round(watermarkOpacity * 100)}%
                    <input
                      type="range"
                      min={0.03}
                      max={0.22}
                      step={0.01}
                      value={watermarkOpacity}
                      onChange={(e) => setWatermarkOpacity(Number(e.target.value))}
                      className="w-24"
                    />
                  </label>
                </div>
              </div>
            </div>
          )}

          {tab === "QR_SUITE" && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
              <div className="font-bold text-slate-900 flex items-center justify-between">
                <span>Configurable 4-QR Suite (On/Off + Position)</span>
                <span className="text-[10px] font-mono text-slate-500">Size: {qrSizeMm}mm</span>
              </div>
              <input
                type="range"
                min={14}
                max={32}
                value={qrSizeMm}
                onChange={(e) => setQrSizeMm(Number(e.target.value))}
                className="w-full"
              />

              {/* Honest compatibility note */}
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[10.5px] text-amber-900 leading-relaxed">
                <strong>Statutory &amp; App Compatibility Note:</strong> GST e-Invoice IRN QR (IRP digital signature) and E-Way Bill QR (NIC Rule 138) are separate statutory QR codes and must not be merged. Use the standard <code className="font-mono">upi://pay</code> QR for PhonePe/GPay/Paytm direct payments, and the ULID link QR (<code className="font-mono">/i/&lt;ulid&gt;</code>) for browser viewing, PDF re-download, and ERP auto-entry.
              </div>

              {[
                { label: "1. e-Invoice IRN QR (GST Rule 48)", on: showQrEinvoice, setOn: setShowQrEinvoice, pos: qrPosEinvoice, setPos: setQrPosEinvoice },
                { label: "2. E-Way Bill QR (NIC Rule 138)", on: showQrEway, setOn: setShowQrEway, pos: qrPosEway, setPos: setQrPosEway },
                { label: "3. Direct UPI Payment QR (PhonePe/GPay/Paytm)", on: showQrPayment, setOn: setShowQrPayment, pos: qrPosPayment, setPos: setQrPosPayment },
                { label: "4. Company + ULID Re-Download / Auto-Entry QR", on: showQrCompanyInfo, setOn: setShowQrCompanyInfo, pos: qrPosCompanyInfo, setPos: setQrPosCompanyInfo },
              ].map((item) => (
                <div key={item.label} className="rounded-lg border border-slate-200 p-2.5 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70">
                  <label className="inline-flex items-center gap-2 font-bold text-slate-800 cursor-pointer">
                    <input type="checkbox" checked={item.on} onChange={(e) => item.setOn(e.target.checked)} />
                    <span>{item.label}</span>
                  </label>
                  <select
                    value={item.pos}
                    onChange={(e) => item.setPos(e.target.value as QrSlotPosition)}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[10.5px] font-semibold"
                  >
                    {QR_POS_OPTIONS.map((p) => (
                      <option key={p.value} value={p.value}>{p.label}</option>
                    ))}
                  </select>
                </div>
              ))}

              {/* UPI Settings */}
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-3 space-y-2">
                <div className="font-bold text-emerald-900">UPI Payment QR Settings (#3)</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input value={upiId} onChange={(e) => setUpiId(e.target.value)} placeholder="UPI ID e.g. business@okaxis" className="rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
                  <input value={upiPayeeName} onChange={(e) => setUpiPayeeName(e.target.value)} placeholder="Payee Name" className="rounded border border-slate-300 bg-white px-2.5 py-1.5" />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                    <input type="checkbox" checked={upiLockInvoiceAmount} onChange={(e) => setUpiLockInvoiceAmount(e.target.checked)} />
                    Lock Exact Invoice Total in QR
                  </label>
                  <input value={upiNotePrefix} onChange={(e) => setUpiNotePrefix(e.target.value)} placeholder="Note prefix (Inv)" className="w-28 rounded border border-slate-300 bg-white px-2 py-1" />
                </div>
              </div>

              {/* Universal Company + ULID QR Settings */}
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 space-y-2">
                <div className="font-bold text-[#4c3cce]">Universal Company &amp; ULID QR Settings (#4)</div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCompanyQrMode("smart_public_url")}
                    className={`rounded border p-1.5 text-left text-[10.5px] font-bold ${
                      companyQrMode === "smart_public_url" ? "border-[#4c3cce] bg-white text-[#4c3cce]" : "border-slate-200 text-slate-600"
                    }`}
                  >
                    ULID Public Link (/i/&lt;ulid&gt;)
                  </button>
                  <button
                    type="button"
                    onClick={() => setCompanyQrMode("erp_json")}
                    className={`rounded border p-1.5 text-left text-[10.5px] font-bold ${
                      companyQrMode === "erp_json" ? "border-[#4c3cce] bg-white text-[#4c3cce]" : "border-slate-200 text-slate-600"
                    }`}
                  >
                    Offline ERP JSON (MYACC1:)
                  </button>
                </div>
                {companyQrMode === "smart_public_url" && (
                  <input
                    value={publicShareBaseUrl}
                    onChange={(e) => setPublicShareBaseUrl(e.target.value)}
                    placeholder="https://erp.easyaccountindia.tech"
                    className="w-full rounded border border-slate-300 bg-white px-2.5 py-1 font-mono text-[10.5px]"
                  />
                )}
                <div className="flex flex-wrap gap-3 text-[10.5px] font-semibold text-slate-700">
                  <label className="inline-flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" checked={companyQrIncludeContact} onChange={(e) => setCompanyQrIncludeContact(e.target.checked)} /> Contact
                  </label>
                  <label className="inline-flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" checked={companyQrIncludeBank} onChange={(e) => setCompanyQrIncludeBank(e.target.checked)} /> Bank
                  </label>
                  <label className="inline-flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" checked={companyQrIncludeUpi} onChange={(e) => setCompanyQrIncludeUpi(e.target.checked)} /> UPI
                  </label>
                  <label className="inline-flex items-center gap-1 cursor-pointer">
                    <input type="checkbox" checked={companyQrIncludeItems} onChange={(e) => setCompanyQrIncludeItems(e.target.checked)} /> Items
                  </label>
                </div>
              </div>
            </div>
          )}

          {tab === "BRAND" && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
              <div className="font-bold text-slate-900">Logo, Digital Signature &amp; Company Profile</div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                    <input type="checkbox" checked={showLogo} onChange={(e) => setShowLogo(e.target.checked)} /> Show Logo
                  </label>
                  <div className="flex gap-1">
                    {(["LEFT", "CENTER", "RIGHT"] as const).map((pos) => (
                      <button
                        key={pos}
                        type="button"
                        onClick={() => setLogoPosition(pos)}
                        className={`rounded px-2 py-0.5 text-[10px] font-bold border ${
                          logoPosition === pos ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white text-slate-600 border-slate-300"
                        }`}
                      >
                        {pos}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="cursor-pointer rounded bg-white border border-indigo-200 px-3 py-1 font-semibold text-[#4c3cce]">
                    Import Logo
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) compressImageUpload(f, 480, setLogoDataUrl);
                      }}
                    />
                  </label>
                  <label className="flex items-center gap-1.5 text-[10.5px]">
                    Size {logoSizePx}px
                    <input type="range" min={36} max={96} value={logoSizePx} onChange={(e) => setLogoSizePx(Number(e.target.value))} className="w-20" />
                  </label>
                  {logoDataUrl && (
                    <button type="button" onClick={() => setLogoDataUrl("")} className="text-rose-600 font-semibold">Remove</button>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-3">
                <label className="cursor-pointer rounded border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]">
                  Upload Signature
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) compressImageUpload(f, 420, setSignatureDataUrl);
                    }}
                  />
                </label>
                {signatureDataUrl && (
                  <>
                    <img src={signatureDataUrl} alt="Signature" className="h-9 rounded border bg-white object-contain p-0.5" />
                    <button type="button" onClick={() => setSignatureDataUrl("")} className="text-rose-600 font-semibold">Remove</button>
                  </>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border-t pt-2">
                <input value={companyTagline} onChange={(e) => setCompanyTagline(e.target.value)} placeholder="Tagline / Subtitle" className="rounded border border-slate-300 px-2.5 py-1.5 sm:col-span-2" />
                <input value={companyPhone} onChange={(e) => setCompanyPhone(e.target.value)} placeholder="Phone" className="rounded border border-slate-300 px-2.5 py-1.5" />
                <input value={companyEmail} onChange={(e) => setCompanyEmail(e.target.value)} placeholder="Email" className="rounded border border-slate-300 px-2.5 py-1.5" />
                <input value={companyPan} onChange={(e) => setCompanyPan(e.target.value.toUpperCase())} placeholder="PAN" className="rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
                <input value={companyUdyamNo} onChange={(e) => setCompanyUdyamNo(e.target.value)} placeholder="MSME / Udyam No" className="rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
                <input value={companyWebsite} onChange={(e) => setCompanyWebsite(e.target.value)} placeholder="Website" className="rounded border border-slate-300 px-2.5 py-1.5 sm:col-span-2" />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 border-t pt-2">
                <div className="sm:col-span-2 font-bold text-slate-800">Bank Details (Printed &amp; in ULID Public Page)</div>
                <input value={bankHolderName} onChange={(e) => setBankHolderName(e.target.value)} placeholder="Account Holder Name" className="rounded border border-slate-300 px-2.5 py-1.5" />
                <input value={bankName} onChange={(e) => setBankName(e.target.value)} placeholder="Bank Name" className="rounded border border-slate-300 px-2.5 py-1.5" />
                <input value={bankAccountNo} onChange={(e) => setBankAccountNo(e.target.value)} placeholder="Account Number" className="rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
                <input value={bankIfsc} onChange={(e) => setBankIfsc(e.target.value.toUpperCase())} placeholder="IFSC Code" className="rounded border border-slate-300 px-2.5 py-1.5 font-mono" />
                <input value={bankBranch} onChange={(e) => setBankBranch(e.target.value)} placeholder="Branch" className="rounded border border-slate-300 px-2.5 py-1.5 sm:col-span-2" />
              </div>

              <div className="space-y-2 border-t pt-2">
                <div className="grid grid-cols-2 gap-2">
                  <input value={headerSubTitle} onChange={(e) => setHeaderSubTitle(e.target.value)} placeholder="Invoice Header Title" className="rounded border border-slate-300 px-2.5 py-1.5" />
                  <input value={copyBadge} onChange={(e) => setCopyBadge(e.target.value)} placeholder="ORIGINAL FOR RECIPIENT" className="rounded border border-slate-300 px-2.5 py-1.5" />
                </div>
                <div className="flex flex-wrap gap-3 font-semibold text-slate-700">
                  <label className="inline-flex items-center gap-1 cursor-pointer"><input type="checkbox" checked={showHsnSummary} onChange={(e) => setShowHsnSummary(e.target.checked)} /> HSN Summary</label>
                  <label className="inline-flex items-center gap-1 cursor-pointer"><input type="checkbox" checked={showBankDetails} onChange={(e) => setShowBankDetails(e.target.checked)} /> Bank Details</label>
                  <label className="inline-flex items-center gap-1 cursor-pointer"><input type="checkbox" checked={showSignature} onChange={(e) => setShowSignature(e.target.checked)} /> Signature</label>
                  <label className="inline-flex items-center gap-1 cursor-pointer"><input type="checkbox" checked={showBalanceLines} onChange={(e) => setShowBalanceLines(e.target.checked)} /> Received/Balance</label>
                  <label className="inline-flex items-center gap-1 cursor-pointer"><input type="checkbox" checked={showReverseChargeLine} onChange={(e) => setShowReverseChargeLine(e.target.checked)} /> RCM Line</label>
                </div>
                <textarea rows={2} value={footerDeclaration} onChange={(e) => setFooterDeclaration(e.target.value)} className="w-full rounded border border-slate-300 px-2.5 py-1.5 text-[11px]" />
              </div>
            </div>
          )}

          {tab === "EWAY" && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
              <div className="font-bold text-slate-900">Official Government Portal E-Way Bill Format</div>
              <p className="text-[11px] text-slate-600">
                Choose the default layout for E-Way Bill PDF downloads — both include official QR code + vector Code 128 barcode!
              </p>
              <button
                type="button"
                onClick={() => setDefaultEwayFormat("nic_portal")}
                className={`w-full rounded-xl border p-3 text-left ${
                  defaultEwayFormat === "nic_portal" ? "border-[#4c3cce] bg-indigo-50 ring-1 ring-[#4c3cce]" : "border-slate-200"
                }`}
              >
                <div className="font-bold text-slate-900">1. Official NIC Portal Format (Part-A / Part-B)</div>
                <div className="text-[10.5px] text-slate-500">Exact ewaybillgst.gov.in layout: Centered QR, bordered key-value table, Part-A, Part-B &amp; Code 128 Barcode.</div>
              </button>
              <button
                type="button"
                onClick={() => setDefaultEwayFormat("nic_detailed")}
                className={`w-full rounded-xl border p-3 text-left ${
                  defaultEwayFormat === "nic_detailed" ? "border-[#4c3cce] bg-indigo-50 ring-1 ring-[#4c3cce]" : "border-slate-200"
                }`}
              >
                <div className="font-bold text-slate-900">2. Detailed 5-Section E-Way Format</div>
                <div className="text-[10.5px] text-slate-500">Top-right QR, Dispatch/Ship To cards, itemized Goods + Tax summary strip, Transporter &amp; Vehicle tables + Barcode.</div>
              </button>
              <button
                type="button"
                onClick={() => void downloadEwayBillPdf(sampleEwayData)}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 px-3 py-2 font-bold text-slate-950"
              >
                <Download className="h-4 w-4" /> Download Sample E-Way Bill PDF
              </button>
            </div>
          )}

          {tab === "QR_TEST" && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
              <div className="font-bold text-slate-900">Test Smart QR Zero-OCR Auto-Import</div>
              <p className="text-[11px] text-slate-600">
                Upload an exported Invoice PDF / PNG / JPG (or paste <code className="font-mono">MYACC1:...</code> or <code className="font-mono">/i/&lt;ulid&gt;</code>) to verify automatic extraction.
              </p>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-2 font-semibold text-white">
                <FileText className="h-3.5 w-3.5" /> Upload Invoice PDF / Image
                <input
                  type="file"
                  accept="application/pdf,image/png,image/jpeg,image/webp,text/plain"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleQrFileTest(f);
                    e.currentTarget.value = "";
                  }}
                />
              </label>
              <textarea
                rows={3}
                value={qrTestInput}
                onChange={(e) => setQrTestInput(e.target.value)}
                placeholder="Or paste MYACC1:{...} or https://.../i/<ulid>"
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-[10.5px]"
              />
              <button
                type="button"
                onClick={handleQrTextTest}
                className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]"
              >
                Decode Pasted Payload
              </button>
              {qrTestSource && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-[10.5px] space-y-1">
                  <div className="font-bold text-slate-800">Source: {qrTestSource}</div>
                  {qrTestParsed ? (
                    <>
                      <div>Company: <strong>{qrTestParsed.company.name}</strong> ({qrTestParsed.company.gstin || "Non-GST"})</div>
                      <div>Invoice: <strong>{qrTestParsed.invoice.invoiceNumber}</strong> • Total: <strong>₹{qrTestParsed.invoice.grandTotal}</strong></div>
                      <div>Bank/UPI: {qrTestParsed.company.bankAccountNo || "—"} • {qrTestParsed.company.upiId || "—"}</div>
                      <div>Items Decoded: <strong>{qrTestParsed.items.length}</strong></div>
                    </>
                  ) : (
                    <div className="font-mono break-all text-slate-600">{qrTestRawFound.join(" | ") || "No payload found"}</div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Live Preview Canvas */}
        <div className="lg:col-span-7">
          <div className="bg-slate-200/70 border border-slate-300 rounded-2xl p-4 sm:p-5 overflow-x-auto">
            {tab === "EWAY" ? (
              <EwayBillPreview data={sampleEwayData} />
            ) : (
              <InvoiceLivePreview data={sampleData} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
