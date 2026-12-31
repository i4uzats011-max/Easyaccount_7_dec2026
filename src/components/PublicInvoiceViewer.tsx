"use client";

import { useEffect, useMemo, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import { Building2, Check, Copy, Download, FileText, Landmark, QrCode, Smartphone, Truck } from "lucide-react";
import { downloadEwayBillPdf } from "@/lib/eway-pdf";
import { downloadBeautifulInvoicePdf, type PdfInvoiceData } from "@/lib/invoice-pdf";
import { buildUniversalCompanyInvoiceQrPayload, buildUpiPaymentUri } from "@/lib/invoice-qr";
import type { EwayBillPrintFormat, InvoiceBackgroundTheme, InvoiceBorderStyle, QrSlotPosition } from "@/lib/features";

interface PublicInvoiceResponse {
  schema: string;
  nanoId: string;
  company: {
    name: string;
    companyCode: string;
    tagline: string;
    gstin: string;
    pan: string;
    address: string;
    pincode: string;
    stateCode: string;
    isGstRegistered: boolean;
    phone: string;
    email: string;
    website: string;
    udyamNo: string;
    logoDataUrl: string;
    logoPosition: "LEFT" | "CENTER" | "RIGHT";
    signatureDataUrl: string;
    bankHolderName: string;
    bankName: string;
    bankAccountNo: string;
    bankIfsc: string;
    bankBranch: string;
    upiId: string;
    upiPayeeName: string;
    upiLockInvoiceAmount: boolean;
    upiNotePrefix: string;
  };
  designConfig: {
    defaultTemplateId: string;
    accentHex: string;
    darkHex: string;
    softBgHex: string;
    pageBgHex: string;
    borderColorHex: string;
    backgroundTheme: InvoiceBackgroundTheme;
    backgroundImageDataUrl: string;
    backgroundImageOpacity: number;
    watermarkText: string;
    watermarkOpacity: number;
    watermarkUseLogo: boolean;
    borderStyle: InvoiceBorderStyle;
    copyBadge: string;
    headerSubTitle: string;
    footerDeclaration: string;
    showHsnSummary: boolean;
    showBankDetails: boolean;
    showSignature: boolean;
    showLogo: boolean;
    showBalanceLines: boolean;
    showReverseChargeLine: boolean;
    showQrEinvoice: boolean;
    showQrEway: boolean;
    showQrPayment: boolean;
    showQrCompanyInfo: boolean;
    qrPosEinvoice: QrSlotPosition;
    qrPosEway: QrSlotPosition;
    qrPosPayment: QrSlotPosition;
    qrPosCompanyInfo: QrSlotPosition;
    qrSizeMm: number;
    defaultEwayFormat: EwayBillPrintFormat;
  };
  invoice: {
    voucherType: string;
    invoiceNumber: string;
    invoiceDate: string;
    effectiveDate: string;
    dueDate: string;
    partyName: string;
    partyGstin: string;
    placeOfSupply: string;
    gstRegistrationType: string;
    currencyCode: string;
    exchangeRate: number;
    taxableAmount: number;
    cgstAmount: number;
    sgstAmount: number;
    igstAmount: number;
    cessAmount: number;
    roundOffAmount: number;
    totalAmount: number;
    paidAmount: number;
    isRcm: boolean;
    ewayBillNo: string;
    ewayDate: string;
    ewayValidUntil: string;
    ewayQrPayload: string;
    vehicleNo: string;
    transporterName: string;
    transporterId: string;
    fromPincode: string;
    toPincode: string;
    distanceKm: number;
    irnNo: string;
    irnAckNo: string;
    irnAckDate: string;
    irnSignedQr: string;
    items: Array<{
      name: string;
      hsnCode: string;
      qty: number;
      unit: string;
      rate: number;
      gstPct: number;
      taxable: number;
      taxAmt: number;
      total: number;
    }>;
  };
}

function fmt(n: number) {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function currSym(code?: string) {
  const c = (code || "INR").toUpperCase();
  if (c === "INR") return "₹";
  if (c === "USD") return "$";
  if (c === "EUR") return "€";
  if (c === "GBP") return "£";
  return `${c} `;
}

export function PublicInvoiceViewer({ nanoId }: { nanoId: string }) {
  const [data, setData] = useState<PublicInvoiceResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [busyPdf, setBusyPdf] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const t = setTimeout(() => {
      if (!active) return;
      setData(null);
      setError(null);
      setPdfError(null);
      fetch(`/api/public/invoice/${encodeURIComponent(nanoId)}`, {
        cache: "no-store",
        signal: controller.signal,
      })
        .then(async (res) => {
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(json.error || "Invoice unavailable");
          if (active) setData(json as PublicInvoiceResponse);
        })
        .catch((err) => {
          if (!active || (err instanceof DOMException && err.name === "AbortError")) return;
          setError(err instanceof Error ? err.message : "Could not load invoice");
        });
    }, 0);
    return () => {
      active = false;
      clearTimeout(t);
      controller.abort();
    };
  }, [nanoId]);

  const upiHref = useMemo(() => {
    if (!data?.company.upiId) return "";
    return buildUpiPaymentUri({
      upiId: data.company.upiId,
      payeeName: data.company.upiPayeeName || data.company.name,
      amount: data.invoice.totalAmount,
      lockAmount: data.company.upiLockInvoiceAmount,
      invoiceNumber: data.invoice.invoiceNumber,
      notePrefix: data.company.upiNotePrefix || "Inv",
      currencyCode: data.invoice.currencyCode,
    });
  }, [data]);

  const copy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  async function handleDownloadInvoice() {
    if (!data) return;
    setBusyPdf(true);
    try {
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      const c = data.company;
      const d = data.designConfig;
      const inv = data.invoice;
      const payload: PdfInvoiceData = {
        format: d.defaultTemplateId,
        docTitle: c.isGstRegistered ? "TAX INVOICE" : "INVOICE",
        copyBadge: d.copyBadge,
        invoiceNumber: inv.invoiceNumber,
        invoiceDate: inv.invoiceDate,
        dueDate: inv.dueDate,
        currencyCode: inv.currencyCode,
        exchangeRate: inv.exchangeRate,
        sellerName: c.name,
        sellerCode: c.companyCode,
        sellerTagline: c.tagline,
        sellerAddress: c.address,
        sellerGstin: c.gstin,
        sellerPan: c.pan,
        sellerPincode: c.pincode,
        sellerPhone: c.phone,
        sellerEmail: c.email,
        sellerWebsite: c.website,
        sellerUdyamNo: c.udyamNo,
        isGstActive: c.isGstRegistered,
        isRcm: inv.isRcm,
        partyName: inv.partyName,
        partyGstin: inv.partyGstin,
        partyRegType: inv.gstRegistrationType,
        placeOfSupply: inv.placeOfSupply || c.stateCode,
        isInterState: inv.igstAmount > 0,
        items: inv.items,
        additionalLedgers: [],
        subtotal: inv.taxableAmount,
        cgstTotal: inv.cgstAmount,
        sgstTotal: inv.sgstAmount,
        igstTotal: inv.igstAmount,
        cessTotal: inv.cessAmount,
        roundOff: inv.roundOffAmount,
        grandTotal: inv.totalAmount,
        receivedAmount: inv.paidAmount,
        amountInWords: `${(inv.currencyCode || "INR").toUpperCase()} ${fmt(inv.totalAmount)} Only`,
        vehicleNo: inv.vehicleNo,
        transporterName: inv.transporterName,
        transporterId: inv.transporterId,
        fromPincode: inv.fromPincode,
        toPincode: inv.toPincode,
        distanceKm: inv.distanceKm,
        ewayBillNo: inv.ewayBillNo,
        ewayDate: inv.ewayDate,
        ewayValidUntil: inv.ewayValidUntil,
        ewayQrPayload: inv.ewayQrPayload,
        irnNo: inv.irnNo,
        irnAckNo: inv.irnAckNo,
        irnAckDate: inv.irnAckDate,
        irnSignedQr: inv.irnSignedQr,
        publicShareId: data.nanoId,
        publicShareBaseUrl: origin,
        bankHolderName: c.bankHolderName,
        bankName: c.bankName,
        bankAccountNo: c.bankAccountNo,
        bankIfsc: c.bankIfsc,
        bankBranch: c.bankBranch,
        logoDataUrl: c.logoDataUrl || undefined,
        logoPosition: c.logoPosition,
        showLogo: d.showLogo,
        signatureDataUrl: c.signatureDataUrl || undefined,
        showHsnSummary: d.showHsnSummary,
        showBankDetails: d.showBankDetails,
        showSignature: d.showSignature,
        showBalanceLines: d.showBalanceLines,
        showReverseChargeLine: d.showReverseChargeLine,
        headerSubTitle: d.headerSubTitle,
        footerDeclaration: d.footerDeclaration,
        accentHex: d.accentHex || undefined,
        darkHex: d.darkHex || undefined,
        softBgHex: d.softBgHex || undefined,
        pageBgHex: d.pageBgHex || undefined,
        borderColorHex: d.borderColorHex || undefined,
        backgroundTheme: d.backgroundTheme,
        backgroundImageDataUrl: d.backgroundImageDataUrl || undefined,
        backgroundImageOpacity: d.backgroundImageOpacity,
        watermarkText: d.watermarkText || undefined,
        watermarkOpacity: d.watermarkOpacity,
        watermarkUseLogo: d.watermarkUseLogo,
        borderStyle: d.borderStyle,
        showQrEinvoice: d.showQrEinvoice,
        showQrEway: d.showQrEway,
        showQrPayment: d.showQrPayment,
        showQrCompanyInfo: d.showQrCompanyInfo,
        qrPosEinvoice: d.qrPosEinvoice,
        qrPosEway: d.qrPosEway,
        qrPosPayment: d.qrPosPayment,
        qrPosCompanyInfo: d.qrPosCompanyInfo,
        qrSizeMm: d.qrSizeMm,
        upiId: c.upiId || undefined,
        upiPayeeName: c.upiPayeeName || undefined,
        upiLockInvoiceAmount: c.upiLockInvoiceAmount,
        upiNotePrefix: c.upiNotePrefix,
      };
      setPdfError(null);
      await downloadBeautifulInvoicePdf(payload);
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : "Could not generate invoice PDF.");
    } finally {
      setBusyPdf(false);
    }
  }

  async function handleDownloadEway(format: EwayBillPrintFormat) {
    if (!data?.invoice.ewayBillNo) return;
    const c = data.company;
    const inv = data.invoice;
    const isPurchaseDoc = inv.voucherType === "PURCHASE" || inv.voucherType === "DEBIT_NOTE";
    setPdfError(null);
    try {
      await downloadEwayBillPdf({
        format,
        ewayBillNo: inv.ewayBillNo,
        ewayDate: inv.ewayDate || inv.invoiceDate,
        generatedBy: `${c.gstin} - ${c.name}`,
        validUntil: inv.ewayValidUntil || inv.dueDate,
        distanceKm: inv.distanceKm || 0,
        docNo: inv.invoiceNumber,
        docDate: inv.invoiceDate,
        supplierGstin: isPurchaseDoc ? inv.partyGstin || "URP" : c.gstin || "URP",
        supplierName: isPurchaseDoc ? inv.partyName : c.name,
        dispatchFromAddress: isPurchaseDoc ? inv.placeOfSupply : c.address,
        dispatchPlace: inv.placeOfSupply,
        dispatchPincode: isPurchaseDoc ? inv.fromPincode : inv.fromPincode || c.pincode,
        recipientGstin: isPurchaseDoc ? c.gstin || "URP" : inv.partyGstin || "URP",
        recipientName: isPurchaseDoc ? c.name : inv.partyName,
        shipToAddress: isPurchaseDoc ? c.address : inv.placeOfSupply,
        deliveryPlace: inv.placeOfSupply,
        deliveryPincode: isPurchaseDoc ? inv.toPincode || c.pincode : inv.toPincode,
        taxableValue: inv.taxableAmount,
        cgstAmt: inv.cgstAmount,
        sgstAmt: inv.sgstAmount,
        igstAmt: inv.igstAmount,
        cessAmt: inv.cessAmount,
        totalValue: inv.totalAmount,
        mainHsnCode: inv.items[0]?.hsnCode || "",
        mainHsnDesc: inv.items[0]?.name || "",
        items: inv.items.map((it) => ({
          hsnCode: it.hsnCode,
          name: it.name,
          qty: it.qty,
          unit: it.unit,
          taxableAmount: it.taxable,
          cgstRate: inv.igstAmount > 0 ? 0 : it.gstPct / 2,
          sgstRate: inv.igstAmount > 0 ? 0 : it.gstPct / 2,
          igstRate: inv.igstAmount > 0 ? it.gstPct : 0,
        })),
        transporterId: inv.transporterId,
        transporterName: inv.transporterName,
        vehicleNo: inv.vehicleNo,
        ewayQrPayload: inv.ewayQrPayload,
      });
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : "Could not generate E-Way Bill PDF.");
    }
  }

  if (error) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 p-6 text-center shadow-sm space-y-2">
          <FileText className="h-8 w-8 mx-auto text-rose-500" />
          <h1 className="text-lg font-bold text-slate-900">Invoice Link Unavailable</h1>
          <p className="text-sm text-slate-600">{error}</p>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center p-6 text-sm text-slate-600">
        Loading verified invoice...
      </div>
    );
  }

  const erpPayload = buildUniversalCompanyInvoiceQrPayload({
    sellerName: data.company.name,
    sellerGstin: data.company.gstin,
    sellerPan: data.company.pan,
    sellerAddress: data.company.address,
    sellerPincode: data.company.pincode,
    sellerPhone: data.company.phone,
    sellerEmail: data.company.email,
    bankHolderName: data.company.bankHolderName,
    bankName: data.company.bankName,
    bankAccountNo: data.company.bankAccountNo,
    bankIfsc: data.company.bankIfsc,
    upiId: data.company.upiId,
    publicShareId: data.nanoId,
    companyQrMode: "erp_json",
    invoiceNumber: data.invoice.invoiceNumber,
    invoiceDate: data.invoice.invoiceDate,
    dueDate: data.invoice.dueDate,
    placeOfSupply: data.invoice.placeOfSupply,
    currencyCode: data.invoice.currencyCode,
    subtotal: data.invoice.taxableAmount,
    cgstTotal: data.invoice.cgstAmount,
    sgstTotal: data.invoice.sgstAmount,
    igstTotal: data.invoice.igstAmount,
    roundOff: data.invoice.roundOffAmount,
    grandTotal: data.invoice.totalAmount,
    ewayBillNo: data.invoice.ewayBillNo,
    ewayValidUntil: data.invoice.ewayValidUntil,
    vehicleNo: data.invoice.vehicleNo,
    irnNo: data.invoice.irnNo,
    irnAckNo: data.invoice.irnAckNo,
    irnAckDate: data.invoice.irnAckDate,
    partyName: data.invoice.partyName,
    partyGstin: data.invoice.partyGstin,
    items: data.invoice.items,
  });

  return (
    <div className="min-h-screen bg-slate-100 py-6 px-3 sm:px-6">
      <div className="max-w-3xl mx-auto space-y-4">
        {/* Header Card */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="bg-[#1c1f2e] text-white p-5 flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              {data.company.logoDataUrl && (
                <img
                  src={data.company.logoDataUrl}
                  alt={data.company.name}
                  className="h-14 w-14 rounded-lg bg-white object-contain p-1 shrink-0"
                />
              )}
              <div>
                <div className="text-xs text-indigo-300 font-semibold uppercase tracking-wider">Verified Smart Invoice</div>
                <h1 className="text-xl font-extrabold">{data.company.name}</h1>
                {data.company.tagline && <div className="text-xs text-slate-300">{data.company.tagline}</div>}
                {(data.company.gstin || (data.company.isGstRegistered && data.company.pan)) && (
                  <div className="text-xs font-mono text-slate-200 mt-1">
                    {data.company.gstin ? `GSTIN: ${data.company.gstin}` : ""}
                    {data.company.gstin && data.company.pan ? " • " : ""}
                    {data.company.pan ? `PAN: ${data.company.pan}` : ""}
                  </div>
                )}
                {data.company.address?.trim() ? (
                  <div className="text-[11px] text-slate-300 mt-0.5 max-w-md leading-snug">
                    {data.company.address.trim()}
                    {data.company.pincode && !data.company.address.includes(data.company.pincode) ? ` - ${data.company.pincode}` : ""}
                  </div>
                ) : data.company.isGstRegistered ? (
                  <div className="mt-1 inline-flex rounded border border-rose-400/70 bg-rose-950/60 px-2 py-0.5 text-[10px] font-bold text-rose-200">
                    Supplier address missing — CGST Rule 46(a)
                  </div>
                ) : null}
              </div>
            </div>
            <div className="text-right">
              <div className="text-xs text-slate-300">Invoice #{data.invoice.invoiceNumber}</div>
              <div className="text-2xl font-extrabold font-mono">{currSym(data.invoice.currencyCode)}{fmt(data.invoice.totalAmount)}</div>
              <div className="text-[11px] text-slate-300">
                Date: {formatDateDdMmYy(data.invoice.invoiceDate)} • Due: {formatDateDdMmYy(data.invoice.dueDate)}
              </div>
            </div>
          </div>

          {/* Primary Actions */}
          <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-2.5">
            {upiHref && (
              <a
                href={upiHref}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 px-4 py-2 text-xs font-bold text-white shadow-sm"
              >
                <Smartphone className="h-4 w-4" /> Pay ₹{fmt(data.invoice.totalAmount)} via UPI (PhonePe / GPay / Paytm)
              </a>
            )}
            <button
              type="button"
              disabled={busyPdf}
              onClick={() => void handleDownloadInvoice()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#4c3cce] hover:bg-[#3f31b8] px-4 py-2 text-xs font-bold text-white disabled:opacity-60"
            >
              <Download className="h-4 w-4" /> {busyPdf ? "Preparing PDF..." : "Download Invoice PDF"}
            </button>
            {data.invoice.ewayBillNo && (
              <button
                type="button"
                onClick={() => void handleDownloadEway(data.designConfig.defaultEwayFormat || "nic_portal")}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 px-3.5 py-2 text-xs font-bold text-amber-900"
              >
                <Truck className="h-4 w-4" /> E-Way Bill PDF ({data.invoice.ewayBillNo})
              </button>
            )}
            <button
              type="button"
              onClick={() => void copy("erp", erpPayload)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-200 bg-white hover:bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-[#4c3cce]"
            >
              {copiedKey === "erp" ? <Check className="h-4 w-4" /> : <QrCode className="h-4 w-4" />}
              {copiedKey === "erp" ? "Copied ERP Data!" : "Copy ERP Auto-Import"}
            </button>
          </div>
          {pdfError && (
            <div className="mx-4 mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {pdfError}
            </div>
          )}

          {/* e-Invoice IRN & E-Way Bill Compliance Details */}
          {(data.invoice.irnNo || data.invoice.ewayBillNo) && (
            <div className="px-5 pt-4 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              {data.invoice.irnNo && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-emerald-950 uppercase text-[10px] tracking-wider">
                      e-Invoice IRN (Verified)
                    </span>
                    <button
                      type="button"
                      onClick={() => void copy("irn", data.invoice.irnNo)}
                      className="text-[10.5px] font-bold text-emerald-800 inline-flex items-center gap-1 hover:underline"
                    >
                      {copiedKey === "irn" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copiedKey === "irn" ? "Copied" : "Copy IRN"}
                    </button>
                  </div>
                  <div className="font-mono text-[10.5px] font-semibold text-emerald-900 break-all">
                    {data.invoice.irnNo}
                  </div>
                  {(data.invoice.irnAckNo || data.invoice.irnAckDate) && (
                    <div className="text-[10.5px] font-mono text-emerald-800">
                      {data.invoice.irnAckNo ? `Ack: ${data.invoice.irnAckNo}` : ""}
                      {data.invoice.irnAckNo && data.invoice.irnAckDate ? " • " : ""}
                      {data.invoice.irnAckDate ? `Date: ${data.invoice.irnAckDate}` : ""}
                    </div>
                  )}
                </div>
              )}
              {data.invoice.ewayBillNo && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-amber-950 uppercase text-[10px] tracking-wider flex items-center gap-1">
                      <Truck className="h-3.5 w-3.5" /> E-Way Bill Details
                    </span>
                    <button
                      type="button"
                      onClick={() => void copy("ewb", data.invoice.ewayBillNo)}
                      className="text-[10.5px] font-bold text-amber-900 inline-flex items-center gap-1 hover:underline"
                    >
                      {copiedKey === "ewb" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copiedKey === "ewb" ? "Copied" : "Copy EWB"}
                    </button>
                  </div>
                  <div className="font-mono text-xs font-extrabold text-amber-950">
                    {data.invoice.ewayBillNo}
                  </div>
                  <div className="text-[10.5px] font-mono text-amber-900 flex flex-wrap gap-x-2">
                    {data.invoice.ewayValidUntil && <span>Valid: {data.invoice.ewayValidUntil}</span>}
                    {data.invoice.vehicleNo && <span>Veh: {data.invoice.vehicleNo}</span>}
                    {data.invoice.transporterName && <span>{data.invoice.transporterName}</span>}
                    {data.invoice.distanceKm > 0 && <span>{data.invoice.distanceKm} km</span>}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Company & Bank Details */}
          <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="rounded-xl border border-slate-200 p-3.5 space-y-1">
              <div className="font-bold text-slate-900 flex items-center gap-1.5">
                <Building2 className="h-4 w-4 text-[#4c3cce]" /> Company Information
              </div>
              {data.company.address && <div className="text-slate-600">{data.company.address}</div>}
              {data.company.phone && <div className="font-mono text-slate-700">Phone: {data.company.phone}</div>}
              {data.company.email && <div className="text-slate-700">Email: {data.company.email}</div>}
              {data.company.website && <div className="text-[#4c3cce]">{data.company.website}</div>}
              {data.company.udyamNo && <div className="font-mono text-slate-600">Udyam/MSME: {data.company.udyamNo}</div>}
              <div className="text-[11px] text-slate-500 pt-1">
                Bill To: <strong className="text-slate-800">{data.invoice.partyName}</strong>
                {data.invoice.partyGstin ? ` (${data.invoice.partyGstin})` : ""}
              </div>
            </div>

            {(data.company.bankAccountNo || data.company.upiId) && (
              <div className="rounded-xl border border-slate-200 p-3.5 space-y-1.5">
                <div className="font-bold text-slate-900 flex items-center gap-1.5">
                  <Landmark className="h-4 w-4 text-emerald-600" /> Bank &amp; Payment Details
                </div>
                {data.company.bankHolderName && <div>Holder: <strong>{data.company.bankHolderName}</strong></div>}
                {data.company.bankName && <div>Bank: <strong>{data.company.bankName}</strong>{data.company.bankBranch ? `, ${data.company.bankBranch}` : ""}</div>}
                {data.company.bankAccountNo && (
                  <div className="flex items-center justify-between gap-2 font-mono">
                    <span>A/c: <strong>{data.company.bankAccountNo}</strong></span>
                    <button
                      type="button"
                      onClick={() => void copy("ac", data.company.bankAccountNo)}
                      className="text-[11px] text-[#4c3cce] inline-flex items-center gap-1"
                    >
                      {copiedKey === "ac" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copiedKey === "ac" ? "Copied" : "Copy"}
                    </button>
                  </div>
                )}
                {data.company.bankIfsc && (
                  <div className="flex items-center justify-between gap-2 font-mono">
                    <span>IFSC: <strong>{data.company.bankIfsc}</strong></span>
                    <button
                      type="button"
                      onClick={() => void copy("ifsc", data.company.bankIfsc)}
                      className="text-[11px] text-[#4c3cce] inline-flex items-center gap-1"
                    >
                      {copiedKey === "ifsc" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copiedKey === "ifsc" ? "Copied" : "Copy"}
                    </button>
                  </div>
                )}
                {data.company.upiId && (
                  <div className="flex items-center justify-between gap-2 font-mono pt-1 border-t border-slate-100">
                    <span>UPI: <strong>{data.company.upiId}</strong></span>
                    <button
                      type="button"
                      onClick={() => void copy("upi", data.company.upiId)}
                      className="text-[11px] text-emerald-700 inline-flex items-center gap-1"
                    >
                      {copiedKey === "upi" ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copiedKey === "upi" ? "Copied" : "Copy"}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Items Table */}
          <div className="px-5 pb-5 overflow-x-auto">
            <table className="w-full text-xs border border-slate-200 rounded-lg overflow-hidden">
              <thead className="bg-slate-100 text-slate-700">
                <tr>
                  <th className="p-2 text-left">Item</th>
                  <th className="p-2 text-center">HSN</th>
                  <th className="p-2 text-right">Qty</th>
                  <th className="p-2 text-right">Rate</th>
                  <th className="p-2 text-right">GST</th>
                  <th className="p-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono text-slate-800">
                {data.invoice.items.map((it, idx) => (
                  <tr key={idx}>
                    <td className="p-2 font-sans font-semibold text-slate-900 whitespace-pre-wrap break-words">{it.name}</td>
                    <td className="p-2 text-center text-slate-700">{it.hsnCode || "-"}</td>
                    <td className="p-2 text-right text-slate-800">{it.qty} {it.unit}</td>
                    <td className="p-2 text-right text-slate-800">{currSym(data.invoice.currencyCode)}{fmt(it.rate)}</td>
                    <td className="p-2 text-right text-slate-800">{it.gstPct}%</td>
                    <td className="p-2 text-right font-bold text-slate-900">{currSym(data.invoice.currencyCode)}{fmt(it.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-3 ml-auto max-w-xs rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs font-mono space-y-1">
              <div className="flex justify-between text-slate-600">
                <span>Taxable Value</span>
                <span>{currSym(data.invoice.currencyCode)}{fmt(data.invoice.taxableAmount)}</span>
              </div>
              {data.invoice.igstAmount > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>IGST</span>
                  <span>{currSym(data.invoice.currencyCode)}{fmt(data.invoice.igstAmount)}</span>
                </div>
              )}
              {(data.invoice.cgstAmount > 0 || data.invoice.sgstAmount > 0) && (
                <>
                  <div className="flex justify-between text-slate-600">
                    <span>CGST</span>
                    <span>{currSym(data.invoice.currencyCode)}{fmt(data.invoice.cgstAmount)}</span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>SGST</span>
                    <span>{currSym(data.invoice.currencyCode)}{fmt(data.invoice.sgstAmount)}</span>
                  </div>
                </>
              )}
              {data.invoice.cessAmount > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>Cess</span>
                  <span>{currSym(data.invoice.currencyCode)}{fmt(data.invoice.cessAmount)}</span>
                </div>
              )}
              {Math.abs(data.invoice.roundOffAmount) > 0.001 && (
                <div className="flex justify-between text-slate-500">
                  <span>Round Off</span>
                  <span>{data.invoice.roundOffAmount >= 0 ? "+" : ""}{fmt(data.invoice.roundOffAmount)}</span>
                </div>
              )}
              <div className="flex justify-between pt-1 border-t border-slate-300 font-extrabold text-slate-900 text-sm">
                <span>Grand Total</span>
                <span>{currSym(data.invoice.currencyCode)}{fmt(data.invoice.totalAmount)}</span>
              </div>
            </div>
            <div className="text-[10px] text-slate-400 font-mono text-center pt-3">
              Public Smart Invoice ID (ULID): {data.nanoId}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
