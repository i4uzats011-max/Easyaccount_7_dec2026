"use client";

import { useEffect, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import type {
  InvoiceBackgroundTheme,
  InvoiceBorderStyle,
  QrSlotPosition,
} from "@/lib/features";
import {
  formatFullSellerAddress,
  formatFullStatutoryAddress,
  formatSimpleAddress,
  getInvoiceTemplate,
  hexToRgbTuple,
  inrAmountInWords,
  type PdfInvoiceData,
} from "@/lib/invoice-pdf";
import {
  buildUniversalCompanyInvoiceQrPayload,
  generateQrDataUrl,
} from "@/lib/invoice-qr";

interface PreviewQrCard {
  key: "einvoice" | "eway" | "payment" | "company";
  label: string;
  line1: string;
  line2: string;
  position: QrSlotPosition;
  url: string;
}

function fmtInr(n: number) {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function OrnateCornerSvg({ className, color }: { className: string; color: string }) {
  return (
    <svg viewBox="0 0 40 40" className={`w-8 h-8 pointer-events-none ${className}`} fill="none" stroke={color}>
      <path d="M2 38 V8 C2 4.5 4.5 2 8 2 H38" strokeWidth="1.2" />
      <path d="M7 30 V12 C7 9.2 9.2 7 12 7 H30" strokeWidth="0.9" />
      <circle cx="9.5" cy="9.5" r="2.2" strokeWidth="1" />
      <circle cx="17" cy="17" r="1.4" fill={color} />
      <circle cx="38" cy="2" r="1.5" fill={color} />
      <circle cx="2" cy="38" r="1.5" fill={color} />
    </svg>
  );
}

export function InvoiceLivePreview({ data }: { data: PdfInvoiceData }) {
  const tpl = data.customTemplateSpec ?? getInvoiceTemplate(data.format);
  const accentRgb = data.accentHex ? hexToRgbTuple(data.accentHex, tpl.accentRgb) : tpl.accentRgb;
  const darkRgb = data.darkHex ? hexToRgbTuple(data.darkHex, tpl.darkRgb) : tpl.darkRgb;
  const softRgb = data.softBgHex ? hexToRgbTuple(data.softBgHex, tpl.softBgRgb) : tpl.softBgRgb;
  const borderRgb = data.borderColorHex
    ? hexToRgbTuple(data.borderColorHex, accentRgb)
    : tpl.defaultBorderHex
      ? hexToRgbTuple(tpl.defaultBorderHex, accentRgb)
      : accentRgb;

  const accentCss = `rgb(${accentRgb.join(",")})`;
  const darkCss = `rgb(${darkRgb.join(",")})`;
  const softCss = `rgb(${softRgb.join(",")})`;
  const borderCss = `rgb(${borderRgb.join(",")})`;

  const bgTheme: InvoiceBackgroundTheme =
    data.backgroundTheme ?? tpl.defaultBackgroundTheme ?? "clean_white";
  const borderStyle: InvoiceBorderStyle =
    data.borderStyle ??
    tpl.defaultBorderStyle ??
    (tpl.layoutStyle === "mybillbook_ornate"
      ? "ornate_gold"
      : tpl.layoutStyle === "tally_boxed" || tpl.layoutStyle === "export_customs"
        ? "double_frame"
        : tpl.layoutStyle === "billbook_grid"
          ? "classic_grid"
          : "none");

  const [qrs, setQrs] = useState<PreviewQrCard[]>([]);
  const curSymbol = (data.currencyCode || "INR").toUpperCase() === "INR" ? "₹" : `${data.currencyCode} `;
  const spMatch = (data.notes || "").match(/\[Service Period:\s*(\d{4}-\d{2}-\d{2})\s+to\s+(\d{4}-\d{2}-\d{2})\]/i);
  const servicePeriodText =
    data.serviceFromDate && data.serviceToDate
      ? `${data.serviceFromDate} → ${data.serviceToDate}`
      : spMatch
        ? `${spMatch[1]} → ${spMatch[2]}`
        : "";

  useEffect(() => {
    let alive = true;
    const run = async () => {
      // Single Consolidated Smart QR Code: Company Info + PDF Download URL + E-Way Bill + e-Invoice IRN (only when present)
      const next: PreviewQrCard[] = [];
      if (data.showQrCompanyInfo ?? true) {
        const payload = buildUniversalCompanyInvoiceQrPayload({
          sellerName: data.sellerName,
          sellerGstin: data.sellerGstin,
          sellerPan: data.sellerPan,
          sellerAddress: data.sellerAddress,
          sellerState: data.sellerState,
          sellerPincode: data.sellerPincode,
          sellerPhone: data.sellerPhone,
          sellerEmail: data.sellerEmail,
          sellerWebsite: data.sellerWebsite,
          sellerUdyamNo: data.sellerUdyamNo,
          bankHolderName: data.bankHolderName,
          bankName: data.bankName,
          bankAccountNo: data.bankAccountNo,
          bankIfsc: data.bankIfsc,
          bankBranch: data.bankBranch,
          upiId: data.upiId,
          upiPayeeName: data.upiPayeeName || data.sellerName,
          includeContact: data.companyQrIncludeContact,
          includeBank: data.companyQrIncludeBank,
          includeUpi: data.companyQrIncludeUpi,
          includeItems: data.companyQrIncludeItems,
          publicShareId: data.publicShareId,
          publicShareBaseUrl: data.publicShareBaseUrl,
          companyQrMode: data.companyQrMode ?? (data.publicShareId ? "smart_public_url" : "erp_json"),
          invoiceNumber: data.invoiceNumber,
          invoiceDate: data.invoiceDate,
          dueDate: data.dueDate,
          placeOfSupply: data.placeOfSupply,
          currencyCode: data.currencyCode,
          exchangeRate: data.exchangeRate,
          subtotal: data.subtotal,
          cgstTotal: data.cgstTotal,
          sgstTotal: data.sgstTotal,
          igstTotal: data.igstTotal,
          cessTotal: data.cessTotal,
          roundOff: data.roundOff,
          grandTotal: data.grandTotal,
          ewayBillNo: data.ewayBillNo,
          irnNo: data.irnNo,
          items: data.items,
        });
        const url = payload ? await generateQrDataUrl(payload, { width: 190, margin: 1 }) : "";
        if (url) {
          const tags: string[] = ["Info", "PDF"];
          if (data.ewayBillNo?.trim()) tags.push("E-Way");
          if (data.irnNo?.trim()) tags.push("e-Inv");
          next.push({
            key: "company",
            label: `Smart QR (${tags.join(" • ")})`,
            line1: data.publicShareId
              ? `ID: ${data.publicShareId.slice(0, 14)}…`
              : data.sellerGstin || data.sellerCode,
            line2: data.ewayBillNo?.trim()
              ? `EWB: ${data.ewayBillNo.trim()}`
              : "Scan: View / Download PDF",
            position: data.qrPosCompanyInfo ?? "FOOTER_RIGHT",
            url,
          });
        }
      }

      if (alive) setQrs(next);
    };
    void run();
    return () => {
      alive = false;
    };
  }, [data, curSymbol]);

  const topLeftQrs = qrs.filter((q) => q.position === "TOP_LEFT");
  const topRightQrs = qrs.filter((q) => q.position === "TOP_RIGHT");
  const footerLeftQrs = qrs.filter((q) => q.position === "FOOTER_LEFT");
  const footerCenterQrs = qrs.filter((q) => q.position === "FOOTER_CENTER");
  const footerRightQrs = qrs.filter((q) => q.position === "FOOTER_RIGHT");
  const footerQrs = [...footerLeftQrs, ...footerCenterQrs, ...footerRightQrs];

  const qrPx = Math.round(((data.qrSizeMm ?? 20) / 20) * 68);
  const logoPx = Math.max(36, Math.min(84, data.logoSizePx ?? 60));
  const hasLogo = data.showLogo !== false && Boolean(data.logoDataUrl);
  const logoPos = data.logoPosition ?? "LEFT";
  const copyBadge = (data.copyBadge ?? "ORIGINAL FOR RECIPIENT").trim();
  const fullSellerAddress = formatFullSellerAddress(data);
  const missingGstSellerAddr = Boolean(data.isGstActive && !fullSellerAddress);
  const billAddressDisplay = formatSimpleAddress(data.partyAddress, data.partyState, data.partyPincode);
  const shipAddressDisplay = formatSimpleAddress(
    data.shipToAddress || data.partyAddress,
    data.shipToState || data.partyState,
    data.shipToPincode || data.partyPincode
  );
  const dispatchAddressDisplay = formatSimpleAddress(
    data.dispatchFromAddress,
    data.dispatchFromState,
    data.dispatchFromPincode
  );

  const renderQrCard = (q: PreviewQrCard, compact = false) => (
    <div
      key={q.key}
      className="bg-white border border-slate-300 rounded-md p-1.5 text-center shadow-sm shrink-0"
      style={{ width: compact ? 86 : Math.max(106, qrPx + 24) }}
    >
      <div className="text-[8px] font-bold leading-tight truncate" style={{ color: accentCss }}>
        {q.label}
      </div>
      <img
        src={q.url}
        alt={q.label}
        className="mx-auto my-0.5 bg-white"
        style={{ width: compact ? 60 : qrPx + 4, height: compact ? 60 : qrPx + 4 }}
      />
      <div className="text-[7.5px] font-mono font-bold text-slate-900 truncate">{q.line1}</div>
      {/* IRN Number shown strictly ONLY when e-Invoicing was actually generated */}
      {data.irnNo?.trim() ? (
        <div className="text-[7px] font-mono text-emerald-800 font-semibold break-all leading-tight mt-0.5">
          IRN: {data.irnNo.trim()}
        </div>
      ) : (
        <div className="text-[7px] text-slate-500 truncate">{q.line2}</div>
      )}
    </div>
  );

  // Exact 1:1 Authentic TallyPrime Classic Print Format (Pure B&W, CGST Sec 31 / Rule 46)
  if (tpl.layoutStyle === "tally_prime_exact") {
    const qtySum = data.items.reduce((s, it) => s + Number(it.qty || 0), 0);
    const sellerCode = data.sellerGstin && /^\d{2}/.test(data.sellerGstin.trim()) ? data.sellerGstin.trim().slice(0, 2) : "";
    const sellerAddrFull = formatFullStatutoryAddress(
      data.sellerAddress,
      data.sellerState,
      data.sellerPincode,
      data.sellerGstin,
      data.isGstActive
    );
    const sellerAddrMissing = Boolean(data.isGstActive && !sellerAddrFull);

    const hasCustomDispatch = Boolean((data.dispatchFromAddress || "").trim() || (data.dispatchFromName || "").trim());
    const dispatchName = (hasCustomDispatch ? data.dispatchFromName : data.sellerName) || data.sellerName;
    const dispatchGstin = data.dispatchFromGstin || data.sellerGstin || "";
    const dispatchAddrFull = hasCustomDispatch
      ? formatFullStatutoryAddress(
          data.dispatchFromAddress,
          data.dispatchFromState || data.sellerState,
          data.dispatchFromPincode || data.sellerPincode,
          dispatchGstin,
          data.isGstActive
        )
      : sellerAddrFull;

    const shipGstin = data.shipToGstin || data.partyGstin || "";
    const shipCode = shipGstin && /^\d{2}/.test(shipGstin.trim()) ? shipGstin.trim().slice(0, 2) : "";
    const shipAddrFull = formatFullStatutoryAddress(
      data.shipToAddress || data.partyAddress,
      data.shipToState || data.partyState,
      data.shipToPincode || data.partyPincode,
      shipGstin,
      data.isGstActive
    );

    const billGstin = data.partyGstin || "";
    const billCode = billGstin && /^\d{2}/.test(billGstin.trim()) ? billGstin.trim().slice(0, 2) : "";
    const billAddrFull = formatFullStatutoryAddress(
      data.partyAddress,
      data.partyState,
      data.partyPincode,
      billGstin,
      data.isGstActive
    );

    const transporterFull = [data.transporterName || "", data.transporterId ? `(${data.transporterId})` : ""].filter(Boolean).join(" ");
    const metaGrid: Array<[string, string, string, string]> = [
      ["Invoice No.", data.invoiceNumber, "Dated", formatDateDdMmYy(data.invoiceDate)],
      ["e-Way Bill No.", data.ewayBillNo || "", "Mode/Terms of Payment", data.dueDate ? `Due ${formatDateDdMmYy(data.dueDate)}` : ""],
      ["Reference No. & Date.", data.referenceNo || data.partyBillNo || "", "Other References", data.partyBillDate ? formatDateDdMmYy(data.partyBillDate) : ""],
      ["Buyer's Order No.", data.referenceNo || "", "Dated", data.partyBillDate ? formatDateDdMmYy(data.partyBillDate) : ""],
      ["Dispatch Doc No.", data.lrNo || "", "Delivery Note Date", data.ewayDate ? formatDateDdMmYy(data.ewayDate) : ""],
      ["Dispatched through", transporterFull, "Destination", data.shipToState || data.placeOfSupply || ""],
      ["Bill of Lading/LR-RR No.", data.lrNo || "", "Motor Vehicle No.", data.vehicleNo || ""],
    ];

    const hsnMap = new Map<string, { hsn: string; taxable: number; rate: number; tax: number }>();
    for (const it of data.items) {
      const k = `${it.hsnCode || "NA"}_${it.gstPct}`;
      const ex = hsnMap.get(k) ?? { hsn: it.hsnCode || "NA", taxable: 0, rate: it.gstPct, tax: 0 };
      ex.taxable += Number(it.taxable || 0);
      ex.tax += Number(it.taxAmt || 0);
      hsnMap.set(k, ex);
    }
    const hsnRows = Array.from(hsnMap.values());
    const totHsnTaxable = hsnRows.reduce((s, h) => s + h.taxable, 0);
    const totHsnTax = hsnRows.reduce((s, h) => s + h.tax, 0);
    const bankLines: Array<{ k: string; v: string }> = [];
    if (data.bankHolderName) bankLines.push({ k: "A/c Holder's Name", v: data.bankHolderName });
    if (data.bankName) bankLines.push({ k: "Bank Name", v: data.bankName });
    if (data.bankAccountNo) bankLines.push({ k: "A/c No.", v: data.bankAccountNo });
    if (data.bankBranch || data.bankIfsc) {
      bankLines.push({ k: "Branch & IFS Code", v: [data.bankBranch, data.bankIfsc].filter(Boolean).join(" & ") });
    }
    const irnQr = qrs.find((q) => q.key === "einvoice");
    const secondaryQr = qrs.find((q) => q.key !== "einvoice");
    const heading = data.docTitle || (data.isGstActive ? "Tax Invoice" : "Bill of Supply");

    return (
      <div className="w-full max-w-2xl mx-auto bg-white text-black shadow-lg p-3 text-[9.5px] font-sans leading-tight">
        {/* Centered classic Tally heading ABOVE outer black frame */}
        <div className="flex items-baseline justify-between mb-1">
          <span className="text-[8.5px] font-bold min-w-[70px]">{data.irnNo?.trim() ? "e-Invoice" : ""}</span>
          <span className="text-[13px] font-bold tracking-tight">{heading}</span>
          <span className="text-[7.5px] italic min-w-[70px] text-right">{copyBadge ? `(${copyBadge})` : ""}</span>
        </div>

        {/* Optional e-Invoice header box (IRN left + Signed QR right) */}
        {data.irnNo?.trim() && (
          <div className="border border-b-0 border-black p-1.5 flex items-start justify-between gap-3 text-[8px]">
            <div className="space-y-0.5 min-w-0 font-mono">
              <div className="break-all"><strong className="font-sans">IRN :</strong> {data.irnNo.trim()}</div>
              <div><strong className="font-sans">Ack No. :</strong> {data.irnAckNo || "—"}</div>
              <div><strong className="font-sans">Ack Date :</strong> {data.irnAckDate ? formatDateDdMmYy(data.irnAckDate) : "—"}</div>
            </div>
            {irnQr?.url && (
              <img src={irnQr.url} alt="e-Invoice QR" className="w-16 h-16 shrink-0 border border-slate-300" />
            )}
          </div>
        )}

        {/* Outer crisp black TallyPrime frame */}
        <div className="border border-black">
          {/* Top 50/50 Statutory Header */}
          <div className="grid grid-cols-1 md:grid-cols-2 border-b border-black">
            {/* Left 4 stacked boxes: Seller Registered | Dispatch From | Ship To | Bill To */}
            <div className="md:border-r border-black divide-y divide-black">
              <div className="p-1.5 flex items-start gap-2">
                {hasLogo && (
                  <img src={data.logoDataUrl} alt="Logo" className="w-9 h-9 object-contain shrink-0" />
                )}
                <div className="min-w-0 space-y-0.5">
                  <div className="font-bold text-[10.5px]">{data.sellerName}</div>
                  {sellerAddrFull ? (
                    <div className="text-[8px]">Regd. Address: {sellerAddrFull}</div>
                  ) : sellerAddrMissing ? (
                    <div className="text-[8px] font-bold text-rose-700">REGISTERED ADDRESS MISSING — CGST Rule 46(a)</div>
                  ) : null}
                  {data.isGstActive && (
                    <div className="text-[8px] font-mono">GSTIN/UIN: <strong>{data.sellerGstin || "—"}</strong></div>
                  )}
                  {data.isGstActive && (
                    <div className="text-[8px]">State Name : {data.sellerState || "—"}{sellerCode ? `, Code : ${sellerCode}` : ""}</div>
                  )}
                  {(data.sellerPhone || data.sellerEmail) && (
                    <div className="text-[7.5px]">
                      {[data.sellerPhone ? `Contact : ${data.sellerPhone}` : "", data.sellerEmail ? `E-Mail : ${data.sellerEmail}` : ""].filter(Boolean).join(" | ")}
                    </div>
                  )}
                </div>
              </div>

              <div className="p-1.5 space-y-0.5">
                <div className="text-[7px] text-slate-700">Dispatch From</div>
                <div className="font-bold text-[9px]">{dispatchName}</div>
                <div className="text-[8px]">{dispatchAddrFull || "Same as Registered Address"}</div>
                {data.isGstActive && dispatchGstin && (
                  <div className="text-[7.5px] font-mono">GSTIN/UIN : {dispatchGstin}</div>
                )}
                {data.dispatchFromPhone && <div className="text-[7.5px]">Ph : {data.dispatchFromPhone}</div>}
              </div>

              <div className="p-1.5 space-y-0.5">
                <div className="text-[7px] text-slate-700">Consignee (Ship to)</div>
                <div className="font-bold text-[9.5px]">{data.shipToName || data.partyName}</div>
                {shipAddrFull && <div className="text-[8px]">{shipAddrFull}</div>}
                {data.isGstActive && (
                  <div className="text-[8px] font-mono">GSTIN/UIN : {shipGstin || "Unregistered"}</div>
                )}
                {data.isGstActive && (
                  <div className="text-[8px]">
                    State Name : {data.shipToState || data.partyState || data.placeOfSupply || "—"}{shipCode ? `, Code : ${shipCode}` : ""}
                  </div>
                )}
                {data.shipToPhone && <div className="text-[7.5px]">Ph : {data.shipToPhone}</div>}
              </div>

              <div className="p-1.5 space-y-0.5">
                <div className="text-[7px] text-slate-700">Buyer (Bill to)</div>
                <div className="font-bold text-[9.5px]">{data.partyName}</div>
                {billAddrFull && <div className="text-[8px]">{billAddrFull}</div>}
                {data.isGstActive && (
                  <div className="text-[8px] font-mono">
                    GSTIN/UIN : {billGstin || "Unregistered"}{data.partyPan ? ` | PAN: ${data.partyPan}` : ""}
                  </div>
                )}
                {data.isGstActive && (
                  <div className="text-[8px]">
                    State Name : {data.partyState || data.placeOfSupply || "—"}{billCode ? `, Code : ${billCode}` : ""}
                  </div>
                )}
                {data.isGstActive && (
                  <div className="text-[8px]">Place of Supply : <strong>{data.placeOfSupply || data.partyState || "—"}</strong></div>
                )}
                {data.partyPhone && <div className="text-[7.5px]">Ph : {data.partyPhone}</div>}
              </div>
            </div>

            {/* Right 2x7 Tally Meta Grid + Terms of Delivery */}
            <div className="flex flex-col divide-y divide-black text-[8px]">
              {metaGrid.map(([k1, v1, k2, v2], i) => (
                <div key={i} className="grid grid-cols-2 divide-x divide-black">
                  <div className="px-1.5 py-1 min-h-[26px]">
                    <div className="text-[6.8px] text-slate-700">{k1}</div>
                    <div className="font-bold font-mono truncate">{v1 || "\u00A0"}</div>
                  </div>
                  <div className="px-1.5 py-1 min-h-[26px]">
                    <div className="text-[6.8px] text-slate-700">{k2}</div>
                    <div className="font-bold font-mono truncate">{v2 || "\u00A0"}</div>
                  </div>
                </div>
              ))}
              <div className="px-1.5 py-1 flex-1 min-h-[34px]">
                <div className="text-[6.8px] text-slate-700">Terms of Delivery</div>
                <div className="text-[8px] mt-0.5">
                  {data.terms || (data.isGstActive && data.placeOfSupply ? `Place of Supply: ${data.placeOfSupply}` : "")}
                </div>
              </div>
            </div>
          </div>

          {/* Classic Tally Item Table (vertical rules only — NO horizontal lines between items) */}
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[8.5px]">
              <thead>
                <tr className="border-b border-black">
                  <th className="p-1 border-r border-black text-center w-7">Sl No.</th>
                  <th className="p-1 border-r border-black text-left">Description of Goods</th>
                  <th className="p-1 border-r border-black text-center">HSN/SAC</th>
                  <th className="p-1 border-r border-black text-right">Quantity</th>
                  <th className="p-1 border-r border-black text-right">Rate</th>
                  <th className="p-1 border-r border-black text-center">per</th>
                  <th className="p-1 text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((it, idx) => (
                  <tr key={idx} className="align-top">
                    <td className="px-1 py-0.5 border-r border-black text-center">{idx + 1}</td>
                    <td className="px-1 py-0.5 border-r border-black font-bold whitespace-pre-wrap break-words">{it.name}</td>
                    <td className="px-1 py-0.5 border-r border-black text-center font-mono">{data.isGstActive ? it.hsnCode || "" : ""}</td>
                    <td className="px-1 py-0.5 border-r border-black text-right font-mono">{it.qty} {it.unit}</td>
                    <td className="px-1 py-0.5 border-r border-black text-right font-mono">{fmtInr(it.rate)}</td>
                    <td className="px-1 py-0.5 border-r border-black text-center">{it.unit}</td>
                    <td className="px-1 py-0.5 text-right font-mono font-bold">{fmtInr(it.taxable || it.total)}</td>
                  </tr>
                ))}
                {data.additionalLedgers.map((add, i) => (
                  <tr key={`add-${i}`}>
                    <td className="px-1 py-0.5 border-r border-black" />
                    <td className="px-1 py-0.5 border-r border-black text-right italic">{add.name}</td>
                    <td className="px-1 py-0.5 border-r border-black" />
                    <td className="px-1 py-0.5 border-r border-black" />
                    <td className="px-1 py-0.5 border-r border-black" />
                    <td className="px-1 py-0.5 border-r border-black" />
                    <td className="px-1 py-0.5 text-right font-mono">{add.kind === "DISCOUNT" ? "(-)" : ""}{fmtInr(add.amount)}</td>
                  </tr>
                ))}
                {data.isGstActive && (data.isInterState ? (
                  data.igstTotal > 0 && (
                    <tr>
                      <td className="px-1 py-0.5 border-r border-black" />
                      <td className="px-1 py-0.5 border-r border-black text-right font-bold italic">OUTPUT IGST</td>
                      <td className="px-1 py-0.5 border-r border-black" />
                      <td className="px-1 py-0.5 border-r border-black" />
                      <td className="px-1 py-0.5 border-r border-black" />
                      <td className="px-1 py-0.5 border-r border-black" />
                      <td className="px-1 py-0.5 text-right font-mono font-bold">{fmtInr(data.igstTotal)}</td>
                    </tr>
                  )
                ) : (
                  <>
                    {data.cgstTotal > 0 && (
                      <tr>
                        <td className="px-1 py-0.5 border-r border-black" />
                        <td className="px-1 py-0.5 border-r border-black text-right font-bold italic">OUTPUT CGST</td>
                        <td className="px-1 py-0.5 border-r border-black" />
                        <td className="px-1 py-0.5 border-r border-black" />
                        <td className="px-1 py-0.5 border-r border-black" />
                        <td className="px-1 py-0.5 border-r border-black" />
                        <td className="px-1 py-0.5 text-right font-mono font-bold">{fmtInr(data.cgstTotal)}</td>
                      </tr>
                    )}
                    {data.sgstTotal > 0 && (
                      <tr>
                        <td className="px-1 py-0.5 border-r border-black" />
                        <td className="px-1 py-0.5 border-r border-black text-right font-bold italic">OUTPUT SGST</td>
                        <td className="px-1 py-0.5 border-r border-black" />
                        <td className="px-1 py-0.5 border-r border-black" />
                        <td className="px-1 py-0.5 border-r border-black" />
                        <td className="px-1 py-0.5 border-r border-black" />
                        <td className="px-1 py-0.5 text-right font-mono font-bold">{fmtInr(data.sgstTotal)}</td>
                      </tr>
                    )}
                  </>
                ))}
                {Math.abs(data.roundOff) > 0.001 && (
                  <tr>
                    <td className="px-1 py-0.5 border-r border-black" />
                    <td className="px-1 py-0.5 border-r border-black text-right italic">Round Off</td>
                    <td className="px-1 py-0.5 border-r border-black" />
                    <td className="px-1 py-0.5 border-r border-black" />
                    <td className="px-1 py-0.5 border-r border-black" />
                    <td className="px-1 py-0.5 border-r border-black" />
                    <td className="px-1 py-0.5 text-right font-mono">{data.roundOff < 0 ? "(-)" : ""}{fmtInr(Math.abs(data.roundOff))}</td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr className="border-t border-b border-black font-bold text-[9px]">
                  <td className="p-1 border-r border-black" />
                  <td className="p-1 border-r border-black text-right" colSpan={2}>Total</td>
                  <td className="p-1 border-r border-black text-right font-mono">{Number(qtySum.toFixed(3))}</td>
                  <td className="p-1 border-r border-black" colSpan={2} />
                  <td className="p-1 text-right font-mono">{curSymbol} {fmtInr(data.grandTotal)}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Amount Chargeable (in words) */}
          <div className="px-2 py-1 border-b border-black flex items-start justify-between gap-2">
            <div>
              <div className="text-[7px]">Amount Chargeable (in words)</div>
              <div className="font-bold text-[8.8px]">{data.amountInWords || inrAmountInWords(data.grandTotal)}</div>
            </div>
            <span className="text-[7.5px] italic shrink-0">E. &amp; O.E</span>
          </div>

          {/* 2-Tier Authentic TallyPrime HSN/SAC Tax Analysis Table */}
          {data.isGstActive && data.showHsnSummary !== false && hsnRows.length > 0 && (
            <>
              <div className="overflow-x-auto border-b border-black">
                <table className="w-full border-collapse text-[7.8px]">
                  <thead>
                    <tr className="border-b border-black">
                      <th rowSpan={2} className="p-1 border-r border-black text-left">HSN/SAC</th>
                      <th rowSpan={2} className="p-1 border-r border-black text-right">Taxable Value</th>
                      {data.isInterState ? (
                        <th colSpan={2} className="p-1 border-r border-black text-center border-b border-black">Integrated Tax</th>
                      ) : (
                        <>
                          <th colSpan={2} className="p-1 border-r border-black text-center border-b border-black">Central Tax</th>
                          <th colSpan={2} className="p-1 border-r border-black text-center border-b border-black">State Tax</th>
                        </>
                      )}
                      <th rowSpan={2} className="p-1 text-right">Total Tax Amount</th>
                    </tr>
                    <tr className="border-b border-black">
                      {data.isInterState ? (
                        <>
                          <th className="p-0.5 border-r border-black text-center">Rate</th>
                          <th className="p-0.5 border-r border-black text-right">Amount</th>
                        </>
                      ) : (
                        <>
                          <th className="p-0.5 border-r border-black text-center">Rate</th>
                          <th className="p-0.5 border-r border-black text-right">Amount</th>
                          <th className="p-0.5 border-r border-black text-center">Rate</th>
                          <th className="p-0.5 border-r border-black text-right">Amount</th>
                        </>
                      )}
                    </tr>
                  </thead>
                  <tbody className="font-mono">
                    {hsnRows.map((h, i) => (
                      <tr key={i} className="border-b border-black/40">
                        <td className="p-0.5 border-r border-black text-left">{h.hsn}</td>
                        <td className="p-0.5 border-r border-black text-right">{fmtInr(h.taxable)}</td>
                        {data.isInterState ? (
                          <>
                            <td className="p-0.5 border-r border-black text-center">{h.rate}%</td>
                            <td className="p-0.5 border-r border-black text-right">{fmtInr(h.tax)}</td>
                          </>
                        ) : (
                          <>
                            <td className="p-0.5 border-r border-black text-center">{h.rate / 2}%</td>
                            <td className="p-0.5 border-r border-black text-right">{fmtInr(h.tax / 2)}</td>
                            <td className="p-0.5 border-r border-black text-center">{h.rate / 2}%</td>
                            <td className="p-0.5 border-r border-black text-right">{fmtInr(h.tax / 2)}</td>
                          </>
                        )}
                        <td className="p-0.5 text-right">{fmtInr(h.tax)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="font-bold font-mono">
                    <tr>
                      <td className="p-1 border-r border-black text-left font-sans">Total</td>
                      <td className="p-1 border-r border-black text-right">{fmtInr(totHsnTaxable)}</td>
                      {data.isInterState ? (
                        <>
                          <td className="p-1 border-r border-black" />
                          <td className="p-1 border-r border-black text-right">{fmtInr(totHsnTax)}</td>
                        </>
                      ) : (
                        <>
                          <td className="p-1 border-r border-black" />
                          <td className="p-1 border-r border-black text-right">{fmtInr(totHsnTax / 2)}</td>
                          <td className="p-1 border-r border-black" />
                          <td className="p-1 border-r border-black text-right">{fmtInr(totHsnTax / 2)}</td>
                        </>
                      )}
                      <td className="p-1 text-right">{fmtInr(totHsnTax)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <div className="px-2 py-1 border-b border-black text-[8px]">
                Tax Amount (in words) : <strong>{inrAmountInWords(totHsnTax)}</strong>
              </div>
            </>
          )}

          {/* Bottom 50/50 PAN + Bank Details + Declaration | for Seller + Authorised Signatory */}
          <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x divide-black">
            <div className="p-2 space-y-1">
              {data.sellerPan && (
                <div className="text-[7.8px]">Company&apos;s PAN : <strong className="font-mono">{data.sellerPan}</strong></div>
              )}
              {data.isGstActive && data.showReverseChargeLine !== false && (
                <div className="text-[7.5px]">Tax Payable on Reverse Charge : <strong>{data.isRcm ? "Yes" : "No"}</strong></div>
              )}
              {data.showBankDetails !== false && bankLines.length > 0 && (
                <div className="pt-0.5">
                  <div className="text-[7.8px] font-bold">Company&apos;s Bank Details</div>
                  {bankLines.map((b) => (
                    <div key={b.k} className="text-[7.5px] font-mono">
                      <span className="font-sans">{b.k} : </span><strong>{b.v}</strong>
                    </div>
                  ))}
                </div>
              )}
              <div className="pt-1">
                <div className="text-[7.8px] font-bold underline">Declaration</div>
                <div className="text-[7.2px] leading-snug">
                  {data.footerDeclaration ||
                    "We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct."}
                </div>
              </div>
            </div>
            <div className="p-2 flex items-end justify-between gap-2 min-h-[78px]">
              <div className="shrink-0">{secondaryQr && renderQrCard(secondaryQr, true)}</div>
              <div className="text-right flex flex-col justify-between h-full min-h-[68px]">
                <div className="font-bold text-[8.5px]">for {data.sellerName}</div>
                <div>
                  {data.showSignature !== false && data.signatureDataUrl?.startsWith("data:image/") && (
                    <img src={data.signatureDataUrl} alt="Signature" className="h-8 ml-auto object-contain" />
                  )}
                  <div className="text-[8px] mt-1">Authorised Signatory</div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Classic Tally Jurisdiction + Computer Generated Invoice footer */}
        <div className="text-center pt-1.5 space-y-0.5">
          {data.sellerState && (
            <div className="text-[7.5px] font-bold">SUBJECT TO {data.sellerState.toUpperCase()} JURISDICTION</div>
          )}
          <div className="text-[7.2px]">This is a Computer Generated Invoice</div>
        </div>
      </div>
    );
  }

  // Authentic Colourful Tally Prime Tax Invoice / e-Invoice Grid (1:1 match to PDF)
  if (tpl.layoutStyle === "tally_prime") {
    const bankInfoLines: Array<{ k: string; v: string }> = [];
    if (data.bankHolderName) bankInfoLines.push({ k: "A/c Holder", v: data.bankHolderName });
    if (data.bankName) bankInfoLines.push({ k: "Bank Name", v: `${data.bankName}${data.bankBranch ? `, ${data.bankBranch}` : ""}` });
    if (data.bankAccountNo) bankInfoLines.push({ k: "A/c No.", v: data.bankAccountNo });
    if (data.bankIfsc) bankInfoLines.push({ k: "IFS Code", v: data.bankIfsc });
    const qtySum = data.items.reduce((s, it) => s + Number(it.qty || 0), 0);
    const hsnMap = new Map<string, { hsn: string; taxable: number; rate: number; tax: number }>();
    for (const it of data.items) {
      const k = `${it.hsnCode || "NA"}_${it.gstPct}`;
      const ex = hsnMap.get(k) ?? { hsn: it.hsnCode || "NA", taxable: 0, rate: it.gstPct, tax: 0 };
      ex.taxable += Number(it.taxable || 0);
      ex.tax += Number(it.taxAmt || 0);
      hsnMap.set(k, ex);
    }
    const hsnRows = Array.from(hsnMap.values());
    const totHsnTax = hsnRows.reduce((s, h) => s + h.tax, 0);
    const metaGrid: Array<[string, string, string, string]> = [
      ["Invoice No.", data.invoiceNumber, "Dated", formatDateDdMmYy(data.invoiceDate)],
      ["e-Way Bill No.", data.ewayBillNo || "—", "Mode/Terms of Payment", data.dueDate ? `Due ${formatDateDdMmYy(data.dueDate)}` : "—"],
      ["Reference No. & Date", data.referenceNo || data.partyBillNo || "—", "Other References", data.partyBillDate ? formatDateDdMmYy(data.partyBillDate) : "—"],
      ["Buyer's Order No.", data.referenceNo || "—", "Dated", data.partyBillDate ? formatDateDdMmYy(data.partyBillDate) : "—"],
      ["Dispatch Doc No.", data.lrNo || "—", "Delivery Note Date", data.ewayDate ? formatDateDdMmYy(data.ewayDate) : "—"],
      ["Dispatched through", data.transporterName || "—", "Destination", data.shipToState || data.placeOfSupply],
      ["LR-RR / BL No.", data.lrNo || "—", "Motor Vehicle No.", data.vehicleNo || "—"],
    ];

    return (
      <div
        className="w-full max-w-2xl mx-auto shadow-xl rounded-sm overflow-hidden text-[9.5px] text-slate-900 border-2"
        style={{ backgroundColor: data.pageBgHex || "#ffffff", borderColor: borderCss }}
      >
        {/* Colourful Tally Title Band */}
        <div
          className="px-3 py-1.5 flex items-center justify-between text-white"
          style={{ backgroundColor: accentCss }}
        >
          <span className="text-[8.5px] font-bold uppercase tracking-wide min-w-[70px]">
            {data.irnNo?.trim() ? "e-Invoice" : ""}
          </span>
          <span className="text-xs font-extrabold uppercase tracking-wider">{data.docTitle || "TAX INVOICE"}</span>
          <span className="text-[8px] font-semibold opacity-90 text-right min-w-[70px] truncate">{copyBadge}</span>
        </div>

        {/* Optional e-Invoice IRN / Ack Strip */}
        {data.irnNo?.trim() && (
          <div
            className="px-2.5 py-1.5 border-b text-[8.5px] font-mono flex flex-wrap gap-x-4 gap-y-0.5"
            style={{ backgroundColor: softCss, borderColor: borderCss, color: darkCss }}
          >
            <span className="break-all"><strong>IRN:</strong> {data.irnNo.trim()}</span>
            {data.irnAckNo && <span><strong>Ack No:</strong> {data.irnAckNo}</span>}
            {data.irnAckDate && <span><strong>Ack Dt:</strong> {formatDateDdMmYy(data.irnAckDate)}</span>}
          </div>
        )}

        {/* 50/50 Boxed Tally Header */}
        <div className="grid grid-cols-1 md:grid-cols-2 border-b" style={{ borderColor: borderCss }}>
          <div className="md:border-r divide-y" style={{ borderColor: borderCss }}>
            <div className="p-2 flex items-start gap-2" style={{ backgroundColor: softCss }}>
              {hasLogo && (
                <img src={data.logoDataUrl} alt="Logo" className="w-10 h-10 object-contain rounded bg-white p-0.5 shrink-0 border border-slate-200" />
              )}
              <div className="min-w-0 leading-tight space-y-0.5">
                <div className="font-extrabold text-[11px]" style={{ color: darkCss }}>{data.sellerName}</div>
                {fullSellerAddress ? (
                  <div className="text-[8.5px] text-slate-700">{fullSellerAddress}</div>
                ) : missingGstSellerAddr ? (
                  <div className="text-[8px] font-bold text-rose-700 bg-rose-50 border border-rose-300 rounded px-1 py-0.5">
                    Supplier address missing — CGST Rule 46(a) violation
                  </div>
                ) : null}
                {data.isGstActive && (
                  <div className="font-mono text-[8.5px] font-semibold">
                    {`GSTIN/UIN: ${data.sellerGstin || "Active"}`}
                  </div>
                )}
                {(data.isGstActive || data.sellerEmail) && (
                  <div className="text-[8px] text-slate-600">
                    {data.isGstActive ? `State Name: ${data.sellerState || "Delhi"}` : ""}
                    {data.isGstActive && data.sellerEmail ? " • " : ""}
                    {data.sellerEmail || ""}
                  </div>
                )}
              </div>
            </div>
            <div className="p-2 leading-tight space-y-0.5" style={{ borderColor: borderCss }}>
              <div className="text-[8px] font-bold uppercase" style={{ color: accentCss }}>Consignee (Ship to)</div>
              <div className="font-bold">{data.shipToName || data.partyName}</div>
              {shipAddressDisplay && <div className="text-[8.5px] text-slate-600">{shipAddressDisplay}</div>}
              {data.isGstActive && (
                <div className="font-mono text-[8px] text-slate-700">GSTIN/UIN: {data.shipToGstin || data.partyGstin || "Unregistered"}</div>
              )}
              {data.isGstActive && (
                <div className="text-[8px] text-slate-600">State Name: {data.shipToState || data.partyState || data.placeOfSupply}</div>
              )}
            </div>
            <div className="p-2 leading-tight space-y-0.5" style={{ borderColor: borderCss }}>
              <div className="text-[8px] font-bold uppercase" style={{ color: accentCss }}>Buyer (Bill to)</div>
              <div className="font-bold">{data.partyName}</div>
              {billAddressDisplay && <div className="text-[8.5px] text-slate-600">{billAddressDisplay}</div>}
              {data.isGstActive && (
                <div className="font-mono text-[8px] text-slate-700">
                  GSTIN/UIN: {data.partyGstin || "Unregistered"}
                  {data.partyPan ? ` • PAN: ${data.partyPan}` : ""}
                </div>
              )}
              {data.isGstActive && (
                <div className="text-[8px] text-slate-600">State Name: {data.partyState || data.placeOfSupply}</div>
              )}
            </div>
          </div>

          <div className="divide-y text-[8.5px]" style={{ borderColor: borderCss }}>
            {metaGrid.map(([k1, v1, k2, v2], i) => (
              <div
                key={i}
                className="grid grid-cols-2 divide-x"
                style={{ borderColor: borderCss, backgroundColor: i === 0 ? softCss : undefined }}
              >
                <div className="px-2 py-1" style={{ borderColor: borderCss }}>
                  <div className="text-[7.5px] text-slate-500">{k1}</div>
                  <div className="font-mono font-bold truncate">{v1}</div>
                </div>
                <div className="px-2 py-1">
                  <div className="text-[7.5px] text-slate-500">{k2}</div>
                  <div className="font-mono font-bold truncate">{v2}</div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Tally Prime Items Table */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[8.5px]">
            <thead style={{ backgroundColor: accentCss, color: "#ffffff" }}>
              <tr>
                <th className="p-1 border text-center w-7" style={{ borderColor: borderCss }}>Sl No.</th>
                <th className="p-1 border text-left" style={{ borderColor: borderCss }}>Description of Goods</th>
                <th className="p-1 border text-center" style={{ borderColor: borderCss }}>HSN/SAC</th>
                <th className="p-1 border text-right" style={{ borderColor: borderCss }}>Quantity</th>
                <th className="p-1 border text-right" style={{ borderColor: borderCss }}>Rate</th>
                <th className="p-1 border text-center" style={{ borderColor: borderCss }}>per</th>
                <th className="p-1 border text-right" style={{ borderColor: borderCss }}>Amount</th>
              </tr>
            </thead>
            <tbody className="font-mono">
              {data.items.map((it, idx) => (
                <tr key={idx}>
                  <td className="p-1 border text-center" style={{ borderColor: borderCss }}>{idx + 1}</td>
                  <td className="p-1 border font-sans font-semibold whitespace-pre-wrap break-words" style={{ borderColor: borderCss }}>{it.name}</td>
                  <td className="p-1 border text-center" style={{ borderColor: borderCss }}>{it.hsnCode || "—"}</td>
                  <td className="p-1 border text-right" style={{ borderColor: borderCss }}>{it.qty} {it.unit}</td>
                  <td className="p-1 border text-right" style={{ borderColor: borderCss }}>{fmtInr(it.rate)}</td>
                  <td className="p-1 border text-center" style={{ borderColor: borderCss }}>{it.unit}</td>
                  <td className="p-1 border text-right font-semibold" style={{ borderColor: borderCss }}>{fmtInr(it.taxable || it.total)}</td>
                </tr>
              ))}
              {data.isGstActive && (data.isInterState ? (
                data.igstTotal > 0 && (
                  <tr>
                    <td className="p-1 border" style={{ borderColor: borderCss }} />
                    <td className="p-1 border text-right font-sans font-bold" colSpan={5} style={{ borderColor: borderCss }}>OUTPUT IGST</td>
                    <td className="p-1 border text-right font-semibold" style={{ borderColor: borderCss }}>{fmtInr(data.igstTotal)}</td>
                  </tr>
                )
              ) : (
                <>
                  {data.cgstTotal > 0 && (
                    <tr>
                      <td className="p-1 border" style={{ borderColor: borderCss }} />
                      <td className="p-1 border text-right font-sans font-bold" colSpan={5} style={{ borderColor: borderCss }}>OUTPUT CGST</td>
                      <td className="p-1 border text-right font-semibold" style={{ borderColor: borderCss }}>{fmtInr(data.cgstTotal)}</td>
                    </tr>
                  )}
                  {data.sgstTotal > 0 && (
                    <tr>
                      <td className="p-1 border" style={{ borderColor: borderCss }} />
                      <td className="p-1 border text-right font-sans font-bold" colSpan={5} style={{ borderColor: borderCss }}>OUTPUT SGST</td>
                      <td className="p-1 border text-right font-semibold" style={{ borderColor: borderCss }}>{fmtInr(data.sgstTotal)}</td>
                    </tr>
                  )}
                </>
              ))}
              {Math.abs(data.roundOff) > 0.001 && (
                <tr>
                  <td className="p-1 border" style={{ borderColor: borderCss }} />
                  <td className="p-1 border text-right font-sans" colSpan={5} style={{ borderColor: borderCss }}>ROUND OFF</td>
                  <td className="p-1 border text-right" style={{ borderColor: borderCss }}>{data.roundOff.toFixed(2)}</td>
                </tr>
              )}
            </tbody>
            <tfoot style={{ backgroundColor: softCss, color: darkCss }}>
              <tr className="font-extrabold text-[9.5px]">
                <td className="p-1.5 border" style={{ borderColor: borderCss }} />
                <td className="p-1.5 border text-right" colSpan={2} style={{ borderColor: borderCss }}>Total</td>
                <td className="p-1.5 border text-right font-mono" style={{ borderColor: borderCss }}>{Number(qtySum.toFixed(3))}</td>
                <td className="p-1.5 border" colSpan={2} style={{ borderColor: borderCss }} />
                <td className="p-1.5 border text-right font-mono" style={{ borderColor: borderCss }}>{curSymbol}{fmtInr(data.grandTotal)}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        {/* Amount in Words */}
        <div className="px-2.5 py-1.5 border-b flex justify-between items-start gap-2" style={{ borderColor: borderCss }}>
          <div>
            <div className="text-[7.5px] text-slate-500">Amount Chargeable (in words)</div>
            <div className="font-bold text-[9px]" style={{ color: darkCss }}>{data.amountInWords}</div>
          </div>
          <span className="italic text-[7.5px] text-slate-500 shrink-0">E. &amp; O.E</span>
        </div>

        {/* HSN/SAC Tax Summary Table */}
        {data.isGstActive && data.showHsnSummary !== false && hsnRows.length > 0 && (
          <div className="overflow-x-auto border-b" style={{ borderColor: borderCss }}>
            <table className="w-full border-collapse text-[8px] font-mono">
              <thead style={{ backgroundColor: softCss, color: darkCss }}>
                <tr>
                  <th className="p-1 border text-left" style={{ borderColor: borderCss }}>HSN/SAC</th>
                  <th className="p-1 border text-right" style={{ borderColor: borderCss }}>Taxable Value</th>
                  {data.isInterState ? (
                    <>
                      <th className="p-1 border text-center" style={{ borderColor: borderCss }}>IGST %</th>
                      <th className="p-1 border text-right" style={{ borderColor: borderCss }}>IGST Amt</th>
                    </>
                  ) : (
                    <>
                      <th className="p-1 border text-center" style={{ borderColor: borderCss }}>CGST %</th>
                      <th className="p-1 border text-right" style={{ borderColor: borderCss }}>CGST Amt</th>
                      <th className="p-1 border text-center" style={{ borderColor: borderCss }}>SGST %</th>
                      <th className="p-1 border text-right" style={{ borderColor: borderCss }}>SGST Amt</th>
                    </>
                  )}
                  <th className="p-1 border text-right" style={{ borderColor: borderCss }}>Total Tax</th>
                </tr>
              </thead>
              <tbody>
                {hsnRows.map((h, i) => (
                  <tr key={i}>
                    <td className="p-1 border" style={{ borderColor: borderCss }}>{h.hsn}</td>
                    <td className="p-1 border text-right" style={{ borderColor: borderCss }}>{fmtInr(h.taxable)}</td>
                    {data.isInterState ? (
                      <>
                        <td className="p-1 border text-center" style={{ borderColor: borderCss }}>{h.rate}%</td>
                        <td className="p-1 border text-right" style={{ borderColor: borderCss }}>{fmtInr(h.tax)}</td>
                      </>
                    ) : (
                      <>
                        <td className="p-1 border text-center" style={{ borderColor: borderCss }}>{h.rate / 2}%</td>
                        <td className="p-1 border text-right" style={{ borderColor: borderCss }}>{fmtInr(h.tax / 2)}</td>
                        <td className="p-1 border text-center" style={{ borderColor: borderCss }}>{h.rate / 2}%</td>
                        <td className="p-1 border text-right" style={{ borderColor: borderCss }}>{fmtInr(h.tax / 2)}</td>
                      </>
                    )}
                    <td className="p-1 border text-right font-bold" style={{ borderColor: borderCss }}>{fmtInr(h.tax)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot style={{ backgroundColor: softCss, color: darkCss }}>
                <tr className="font-bold">
                  <td className="p-1 border text-right" style={{ borderColor: borderCss }}>Total</td>
                  <td className="p-1 border text-right" style={{ borderColor: borderCss }}>{fmtInr(data.subtotal)}</td>
                  {data.isInterState ? (
                    <>
                      <td className="p-1 border" style={{ borderColor: borderCss }} />
                      <td className="p-1 border text-right" style={{ borderColor: borderCss }}>{fmtInr(totHsnTax)}</td>
                    </>
                  ) : (
                    <>
                      <td className="p-1 border" style={{ borderColor: borderCss }} />
                      <td className="p-1 border text-right" style={{ borderColor: borderCss }}>{fmtInr(totHsnTax / 2)}</td>
                      <td className="p-1 border" style={{ borderColor: borderCss }} />
                      <td className="p-1 border text-right" style={{ borderColor: borderCss }}>{fmtInr(totHsnTax / 2)}</td>
                    </>
                  )}
                  <td className="p-1 border text-right" style={{ borderColor: borderCss }}>{fmtInr(totHsnTax)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {/* Bottom Bank Details + Declaration + Signature + QR */}
        <div className="grid grid-cols-1 sm:grid-cols-2 divide-y sm:divide-y-0 sm:divide-x" style={{ borderColor: borderCss }}>
          <div className="p-2 space-y-1.5" style={{ borderColor: borderCss }}>
            {data.showBankDetails !== false && bankInfoLines.length > 0 && (
              <div>
                <div className="text-[8px] font-bold" style={{ color: accentCss }}>Company&apos;s Bank Details</div>
                {bankInfoLines.map((b) => (
                  <div key={b.k} className="text-[8px] font-mono">
                    <span className="font-sans text-slate-500">{b.k}: </span>
                    <span className="font-semibold">{b.v}</span>
                  </div>
                ))}
              </div>
            )}
            <div>
              <div className="text-[8px] font-bold" style={{ color: accentCss }}>Declaration</div>
              <div className="text-[7.5px] text-slate-600 leading-snug">
                {data.footerDeclaration ||
                  "We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct."}
              </div>
            </div>
          </div>
          <div className="p-2 flex items-end justify-between gap-2">
            <div className="shrink-0">{qrs[0] && renderQrCard(qrs[0], true)}</div>
            <div className="text-right flex flex-col justify-between h-full min-h-[72px]">
              <div className="font-bold text-[8.5px]" style={{ color: darkCss }}>for {data.sellerName}</div>
              <div>
                {data.showSignature !== false && data.signatureDataUrl && (
                  <img src={data.signatureDataUrl} alt="Signature" className="h-8 ml-auto object-contain" />
                )}
                <div className="text-[8px] font-semibold text-slate-700 mt-1">Authorised Signatory</div>
              </div>
            </div>
          </div>
        </div>
        <div className="py-1 text-center text-[7.5px] text-slate-500 border-t" style={{ borderColor: borderCss }}>
          This is a Computer Generated Invoice
        </div>
      </div>
    );
  }

  // Thermal 80mm POS receipt preview
  if (tpl.layoutStyle === "thermal_pos") {
    const posQrs = qrs.filter((q) => q.key === "payment" || q.key === "company").slice(0, 2);
    return (
      <div className="bg-white border border-slate-300 shadow-xl rounded-md w-full max-w-[300px] mx-auto p-4 text-[10.5px] font-mono text-slate-900 space-y-2">
        <div className="text-center space-y-0.5 border-b border-dashed border-slate-400 pb-2">
          <div className="font-bold text-sm font-sans">{data.sellerName}</div>
          {fullSellerAddress ? (
            <div className="text-[9.5px] text-slate-600">{fullSellerAddress}</div>
          ) : missingGstSellerAddr ? (
            <div className="text-[8.5px] font-bold text-rose-700">Address missing — CGST Rule 46(a)</div>
          ) : null}
          {data.isGstActive && data.sellerGstin && <div className="text-[9.5px]">GSTIN: {data.sellerGstin}</div>}
          <div className="font-bold pt-1">{data.docTitle} • {data.invoiceNumber}</div>
          <div className="text-[9px] text-slate-600">Dt: {formatDateDdMmYy(data.invoiceDate)} | {data.partyName}</div>
        </div>
        <div className="space-y-1.5 border-b border-dashed border-slate-400 pb-2">
          {data.items.map((it, i) => (
            <div key={i}>
              <div className="font-bold font-sans">{it.name}</div>
              <div className="flex justify-between text-[10px]">
                <span>{it.qty} {it.unit} × {fmtInr(it.rate)}</span>
                <span>{curSymbol}{fmtInr(it.total)}</span>
              </div>
            </div>
          ))}
        </div>
        <div className="flex justify-between text-xs font-extrabold pt-1">
          <span>TOTAL</span>
          <span>{curSymbol}{fmtInr(data.grandTotal)}</span>
        </div>
        {posQrs.length > 0 && (
          <div className="flex justify-center gap-2 pt-2">
            {posQrs.map((q) => renderQrCard(q, true))}
          </div>
        )}
        <div className="text-center text-[9.5px] text-slate-500 pt-1">Thank you for your business!</div>
      </div>
    );
  }

  const bankLines: Array<{ k: string; v: string }> = [];
  if (data.bankHolderName) bankLines.push({ k: "Name", v: data.bankHolderName });
  if (data.bankIfsc) bankLines.push({ k: "IFSC", v: data.bankIfsc });
  if (data.bankAccountNo) bankLines.push({ k: "Account No", v: data.bankAccountNo });
  if (data.bankName) bankLines.push({ k: "Bank Name", v: `${data.bankName}${data.bankBranch ? `, ${data.bankBranch}` : ""}` });

  const totalQty = data.items.reduce((s, it) => s + Number(it.qty || 0), 0);
  const totalItemTax = data.items.reduce((s, it) => s + Number(it.taxAmt || 0), 0);
  const totalItemAmt = data.items.reduce((s, it) => s + Number(it.total || 0), 0);

  const wmText = (data.watermarkText || (bgTheme === "subtle_watermark" ? data.sellerName : "")).trim();
  const outerBorderClass =
    borderStyle === "thin_solid"
      ? "border"
      : borderStyle === "double_frame" || borderStyle === "ornate_gold"
        ? "border-2"
        : borderStyle === "classic_grid"
          ? "border-2"
          : "border border-slate-200";

  return (
    <div
      className={`relative shadow-xl w-full max-w-2xl mx-auto overflow-hidden rounded-sm text-[10.5px] text-slate-900 ${outerBorderClass}`}
      style={{
        backgroundColor:
          data.pageBgHex || (bgTheme === "tinted_frame" ? softCss : "#ffffff"),
        borderColor: borderStyle === "none" ? undefined : borderCss,
        borderLeftWidth: tpl.layoutStyle === "sidebar_accent" ? 10 : undefined,
        borderLeftColor: tpl.layoutStyle === "sidebar_accent" ? accentCss : undefined,
      }}
    >
      {/* Ruled ledger subtle lines */}
      {bgTheme === "ruled_ledger" && (
        <div
          className="absolute inset-0 pointer-events-none opacity-45"
          style={{
            backgroundImage:
              "repeating-linear-gradient(to bottom, transparent, transparent 22px, #e2e8f0 23px)",
          }}
        />
      )}

      {/* Custom Uploaded Background Theme Image */}
      {bgTheme === "custom_image" && data.backgroundImageDataUrl && (
        <img
          src={data.backgroundImageDataUrl}
          alt=""
          aria-hidden="true"
          className="absolute inset-0 w-full h-full object-cover pointer-events-none"
          style={{ opacity: data.backgroundImageOpacity ?? 0.12 }}
        />
      )}

      {/* Diagonal Watermark (Text or Logo) */}
      {(wmText || (data.watermarkUseLogo && data.logoDataUrl)) && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none overflow-hidden">
          {data.watermarkUseLogo && data.logoDataUrl ? (
            <img
              src={data.logoDataUrl}
              alt=""
              className="w-56 h-56 object-contain"
              style={{ opacity: data.watermarkOpacity ?? 0.08 }}
            />
          ) : (
            <span
              className="text-4xl font-black uppercase tracking-widest -rotate-30 select-none whitespace-nowrap"
              style={{ color: accentCss, opacity: data.watermarkOpacity ?? 0.08 }}
            >
              {wmText}
            </span>
          )}
        </div>
      )}

      {/* Inner double-border frame */}
      {(borderStyle === "double_frame" || borderStyle === "ornate_gold") && (
        <div
          className="absolute inset-1.5 border pointer-events-none"
          style={{ borderColor: borderCss, opacity: 0.7 }}
        />
      )}

      {/* Ornate Corner Flourishes */}
      {borderStyle === "ornate_gold" && (
        <>
          <OrnateCornerSvg color={borderCss} className="absolute top-1 left-1" />
          <OrnateCornerSvg color={borderCss} className="absolute top-1 right-1 scale-x-[-1]" />
          <OrnateCornerSvg color={borderCss} className="absolute bottom-1 left-1 scale-y-[-1]" />
          <OrnateCornerSvg color={borderCss} className="absolute bottom-1 right-1 scale-[-1]" />
        </>
      )}

      {/* Corner Brackets */}
      {borderStyle === "corner_brackets" && (
        <>
          <div className="absolute top-2 left-2 w-6 h-6 border-t-2 border-l-2 pointer-events-none" style={{ borderColor: borderCss }} />
          <div className="absolute top-2 right-2 w-6 h-6 border-t-2 border-r-2 pointer-events-none" style={{ borderColor: borderCss }} />
          <div className="absolute bottom-2 left-2 w-6 h-6 border-b-2 border-l-2 pointer-events-none" style={{ borderColor: borderCss }} />
          <div className="absolute bottom-2 right-2 w-6 h-6 border-b-2 border-r-2 pointer-events-none" style={{ borderColor: borderCss }} />
        </>
      )}

      <div className={`relative z-10 ${bgTheme === "tinted_frame" ? "m-2.5 bg-white shadow-sm rounded-sm overflow-hidden" : ""}`}>
        {/* ==================== HEADER ==================== */}
        {tpl.layoutStyle === "banner" ? (
          <div
            className="p-4 flex justify-between items-start gap-3 text-white border-b-4"
            style={{ backgroundColor: accentCss, borderBottomColor: darkCss }}
          >
            <div className={`flex items-start gap-3 ${logoPos === "CENTER" ? "flex-col" : ""}`}>
              {topLeftQrs.length > 0
                ? renderQrCard(topLeftQrs[0], true)
                : hasLogo && logoPos !== "RIGHT" && (
                    <img
                      src={data.logoDataUrl}
                      alt="Logo"
                      className="rounded bg-white object-contain p-1 shadow shrink-0"
                      style={{ width: logoPx, height: logoPx }}
                    />
                  )}
              <div>
                <div className="text-base font-extrabold tracking-tight">{data.sellerName}</div>
                {data.sellerTagline && <div className="text-[9.5px] opacity-90">{data.sellerTagline}</div>}
                {data.isGstActive && (
                  <div className="text-[9.5px] font-mono opacity-95 mt-0.5">
                    {`GSTIN: ${data.sellerGstin || "Active"}`}
                    {data.sellerPan ? ` | PAN: ${data.sellerPan}` : ""}
                  </div>
                )}
                {(data.sellerPhone || data.sellerEmail) && (
                  <div className="text-[9px] opacity-85">{[data.sellerPhone, data.sellerEmail].filter(Boolean).join(" • ")}</div>
                )}
                {fullSellerAddress ? (
                  <div className="text-[9px] opacity-95 max-w-sm leading-snug">{fullSellerAddress}</div>
                ) : missingGstSellerAddr ? (
                  <div className="text-[8.5px] font-bold bg-rose-900/60 border border-rose-200 rounded px-1.5 py-0.5 mt-0.5 inline-block">
                    Address missing — CGST Rule 46(a) violation
                  </div>
                ) : null}
              </div>
            </div>
            <div className="flex items-start gap-2.5 text-right shrink-0">
              <div>
                <div className="font-extrabold text-sm uppercase">{data.docTitle}</div>
                {copyBadge && <div className="text-[8.5px] opacity-85 uppercase tracking-wide">{copyBadge}</div>}
                <div className="font-mono text-[10px] font-semibold mt-1">No: {data.invoiceNumber}</div>
                <div className="font-mono text-[9.5px] opacity-90">Date: {formatDateDdMmYy(data.invoiceDate)}</div>
                <div className="font-mono text-[9.5px] opacity-90">Due: {formatDateDdMmYy(data.dueDate)}</div>
              </div>
              {topRightQrs.length > 0
                ? renderQrCard(topRightQrs[0], true)
                : hasLogo && logoPos === "RIGHT" && (
                    <img
                      src={data.logoDataUrl}
                      alt="Logo"
                      className="rounded bg-white object-contain p-1 shadow shrink-0"
                      style={{ width: logoPx, height: logoPx }}
                    />
                  )}
            </div>
          </div>
        ) : tpl.layoutStyle === "mybillbook_ornate" ? (
          <div className="px-5 pt-5 pb-2 space-y-3">
            <div className="flex justify-between items-start gap-3">
              <div className="flex items-start gap-3.5">
                {topLeftQrs.length > 0
                  ? renderQrCard(topLeftQrs[0], true)
                  : hasLogo && logoPos !== "RIGHT" && (
                      <img
                        src={data.logoDataUrl}
                        alt="Logo"
                        className="rounded-md bg-white border border-slate-200 object-contain p-1 shrink-0"
                        style={{ width: logoPx + 8, height: logoPx + 8 }}
                      />
                    )}
                <div className="space-y-0.5">
                  <div className="text-lg font-bold font-serif" style={{ color: darkCss }}>
                    {data.sellerName}
                  </div>
                  {data.sellerTagline && <div className="text-[10px] text-slate-600">{data.sellerTagline}</div>}
                  {data.isGstActive && (
                    <div className="text-[9.5px] text-slate-800 font-semibold">
                      {data.sellerPan ? `PAN: ${data.sellerPan}  ` : ""}
                      {`GSTIN: ${data.sellerGstin || "Active"}`}
                    </div>
                  )}
                  {(data.sellerPhone || data.sellerEmail) && (
                    <div className="text-[9.5px] text-slate-600">
                      {[data.sellerPhone ? `📞 ${data.sellerPhone}` : "", data.sellerEmail ? `✉ ${data.sellerEmail}` : ""]
                        .filter(Boolean)
                        .join("   ")}
                    </div>
                  )}
                  {fullSellerAddress ? (
                    <div className="text-[9px] text-slate-600 max-w-sm">{fullSellerAddress}</div>
                  ) : missingGstSellerAddr ? (
                    <div className="text-[8.5px] font-bold text-rose-700">Address missing — CGST Rule 46(a) violation</div>
                  ) : null}
                </div>
              </div>
              <div className="flex items-start gap-2.5 text-right shrink-0">
                <div>
                  <div className="text-sm font-extrabold tracking-wide text-slate-900">{data.docTitle.toUpperCase()}</div>
                  {copyBadge && (
                    <div className="inline-block mt-1 border border-slate-400 rounded px-2 py-0.5 text-[8px] font-bold text-slate-700 bg-white">
                      {copyBadge}
                    </div>
                  )}
                </div>
                {topRightQrs.length > 0
                  ? renderQrCard(topRightQrs[0], true)
                  : hasLogo && logoPos === "RIGHT" && (
                      <img
                        src={data.logoDataUrl}
                        alt="Logo"
                        className="rounded-md bg-white border border-slate-200 object-contain p-1 shrink-0"
                        style={{ width: logoPx + 6, height: logoPx + 6 }}
                      />
                    )}
              </div>
            </div>
            <div
              className="border-y-2 py-2 grid grid-cols-2 sm:grid-cols-5 gap-2 text-[9.5px]"
              style={{ borderColor: borderCss }}
            >
              <div>
                <div className="font-bold text-slate-500">Invoice No.</div>
                <div className="font-mono font-semibold">{data.invoiceNumber}</div>
              </div>
              <div>
                <div className="font-bold text-slate-500">Invoice Date</div>
                <div className="font-mono">{formatDateDdMmYy(data.invoiceDate)}</div>
              </div>
              <div>
                <div className="font-bold text-slate-500">Due Date</div>
                <div className="font-mono">{formatDateDdMmYy(data.dueDate)}</div>
              </div>
              <div>
                <div className="font-bold text-slate-500">E-Way Bill</div>
                <div className="font-mono">{data.ewayBillNo || "—"}</div>
              </div>
              <div>
                <div className="font-bold text-slate-500">Vehicle No.</div>
                <div className="font-mono">{data.vehicleNo || "—"}</div>
              </div>
            </div>
          </div>
        ) : tpl.layoutStyle === "billbook_grid" ? (
          <div className="px-4 pt-4">
            <div className="border border-slate-700">
              <div className="flex justify-between items-center px-3 py-1 border-b border-slate-700 text-[9px] font-bold">
                <span>{data.isGstActive ? `GSTIN: ${data.sellerGstin || "Active"}` : ""}</span>
                <span>{data.docTitle.toUpperCase()}</span>
                <span>{data.sellerPhone ? `Ph: ${data.sellerPhone}` : copyBadge}</span>
              </div>
              <div className="flex items-center justify-between p-3 gap-3">
                {hasLogo && (
                  <img
                    src={data.logoDataUrl}
                    alt="Logo"
                    className="object-contain shrink-0"
                    style={{ width: logoPx, height: logoPx }}
                  />
                )}
                <div className="text-center flex-1">
                  <div className="text-lg font-extrabold" style={{ color: darkCss }}>{data.sellerName}</div>
                  {data.sellerTagline && <div className="text-[9.5px] text-slate-700">{data.sellerTagline}</div>}
                  {fullSellerAddress ? (
                    <div className="text-[9px] text-slate-600">{fullSellerAddress}</div>
                  ) : missingGstSellerAddr ? (
                    <div className="text-[8.5px] font-bold text-rose-700">Address missing — CGST Rule 46(a) violation</div>
                  ) : null}
                </div>
                {topRightQrs.length > 0 && renderQrCard(topRightQrs[0], true)}
              </div>
              <div
                className="flex flex-wrap justify-between items-center gap-x-3 gap-y-0.5 px-3 py-1 border-t border-slate-700 text-[9.5px] font-bold"
                style={{ backgroundColor: softCss }}
              >
                <span>Inv. No.: {data.invoiceNumber}</span>
                <span>Reverse Charge (Y/N): {data.isRcm ? "YES" : "NO"}</span>
                <span>Date: {formatDateDdMmYy(data.invoiceDate)}</span>
                {data.vehicleNo && <span>Veh: {data.vehicleNo}</span>}
                {data.lrNo && <span>LR: {data.lrNo}</span>}
                {data.referenceNo && <span>PO/Ref: {data.referenceNo}</span>}
                {servicePeriodText && <span>Service Period: {servicePeriodText}</span>}
              </div>
            </div>
          </div>
        ) : (
          <div
            className="p-4 flex justify-between items-start gap-3 border-b-2"
            style={{
              backgroundColor: tpl.layoutStyle === "minimal_clean" ? "#ffffff" : softCss,
              borderBottomColor: accentCss,
            }}
          >
            <div className="flex items-start gap-3">
              {topLeftQrs.length > 0
                ? renderQrCard(topLeftQrs[0], true)
                : hasLogo && logoPos !== "RIGHT" && (
                    <img
                      src={data.logoDataUrl}
                      alt="Logo"
                      className="rounded bg-white object-contain p-1 border border-slate-200 shrink-0"
                      style={{ width: logoPx, height: logoPx }}
                    />
                  )}
              <div>
                <div className="text-base font-extrabold" style={{ color: darkCss }}>{data.sellerName}</div>
                {data.sellerTagline && <div className="text-[9.5px] text-slate-600">{data.sellerTagline}</div>}
                {data.isGstActive && (
                  <div className="text-[9.5px] font-mono text-slate-700 mt-0.5">
                    {`GSTIN: ${data.sellerGstin || "Active"}`}
                  </div>
                )}
                {fullSellerAddress ? (
                  <div className="text-[9px] text-slate-600 max-w-xs">{fullSellerAddress}</div>
                ) : missingGstSellerAddr ? (
                  <div className="text-[8.5px] font-bold text-rose-700">Address missing — CGST Rule 46(a) violation</div>
                ) : null}
              </div>
            </div>
            <div className="flex items-start gap-2.5 text-right shrink-0">
              <div>
                <div className="font-extrabold text-sm uppercase" style={{ color: accentCss }}>{data.docTitle}</div>
                {copyBadge && <div className="text-[8.5px] font-semibold text-slate-500">{copyBadge}</div>}
                <div className="font-mono text-[10px] font-bold mt-1">No: {data.invoiceNumber}</div>
                <div className="font-mono text-[9px] text-slate-600">Date: {formatDateDdMmYy(data.invoiceDate)} | Due: {formatDateDdMmYy(data.dueDate)}</div>
                {(data.vehicleNo || data.lrNo || data.referenceNo || data.ewayBillNo || servicePeriodText) && (
                  <div className="font-mono text-[8.5px] text-slate-700 mt-0.5 space-x-2">
                    {servicePeriodText && <span className="font-semibold text-[#4c3cce]">Service Period: {servicePeriodText}</span>}
                    {data.referenceNo && <span>PO/Ref: {data.referenceNo}</span>}
                    {data.vehicleNo && <span>Veh: {data.vehicleNo}</span>}
                    {data.lrNo && <span>LR: {data.lrNo}</span>}
                    {data.ewayBillNo && <span>EWB: {data.ewayBillNo}</span>}
                  </div>
                )}
              </div>
              {topRightQrs.length > 0 && renderQrCard(topRightQrs[0], true)}
            </div>
          </div>
        )}

        {/* ==================== BODY ==================== */}
        <div className="p-4 sm:px-5 space-y-3">
          {/* Bill To / Ship To / Optional Dispatch From */}
          <div
            className={`grid ${
              data.dispatchFromName || data.dispatchFromAddress || data.dispatchFromGstin
                ? "grid-cols-1 sm:grid-cols-3"
                : "grid-cols-2"
            } gap-3 p-2.5 ${
              tpl.layoutStyle === "mybillbook_ornate"
                ? "divide-x-2"
                : "rounded-md border border-slate-200 bg-slate-50/70"
            }`}
            style={{ borderColor: tpl.layoutStyle === "mybillbook_ornate" ? accentCss : undefined }}
          >
            <div className="space-y-0.5 pr-2">
              <div className="text-[9px] font-bold uppercase" style={{ color: accentCss }}>Bill To</div>
              <div className="font-bold text-slate-900">{data.partyName}</div>
              {billAddressDisplay && <div className="text-[9px] text-slate-600">{billAddressDisplay}</div>}
              {data.isGstActive && (
                <div className="text-[9px] font-mono text-slate-700">GSTIN: {data.partyGstin || "Unregistered"}</div>
              )}
              {data.isGstActive && (
                <div className="text-[9px] text-slate-600">Place of Supply: {data.placeOfSupply}</div>
              )}
              {(data.partyPhone || data.partyEmail) && (
                <div className="text-[9px] font-mono text-slate-700">
                  {[data.partyPhone ? `Ph: ${data.partyPhone}` : "", data.partyEmail || ""].filter(Boolean).join(" • ")}
                </div>
              )}
              {data.isGstActive && (
                <div className="text-[8.5px] font-mono text-slate-600">
                  Reverse Charge: {data.isRcm ? "YES" : "NO"}
                </div>
              )}
            </div>
            <div className="space-y-0.5 px-2">
              <div className="text-[9px] font-bold uppercase" style={{ color: accentCss }}>Ship To</div>
              <div className="font-bold text-slate-900">{data.shipToName || data.partyName}</div>
              {shipAddressDisplay && <div className="text-[9px] text-slate-600">{shipAddressDisplay}</div>}
              {data.shipToPhone && (
                <div className="text-[9px] font-mono text-slate-700">Ph: {data.shipToPhone}</div>
              )}
              {(data.vehicleNo || data.ewayBillNo || data.driverMobile) && (
                <div className="text-[9px] font-mono text-slate-700">
                  {[
                    data.ewayBillNo ? `EWB: ${data.ewayBillNo}` : "",
                    data.vehicleNo ? `Veh: ${data.vehicleNo}` : "",
                    data.driverMobile ? `Driver: ${data.driverMobile}` : "",
                  ]
                    .filter(Boolean)
                    .join(" • ")}
                </div>
              )}
              {data.irnNo && (
                <div className="text-[8.5px] font-mono text-emerald-700 truncate">IRN: {data.irnNo}</div>
              )}
            </div>
            {(data.dispatchFromName || data.dispatchFromAddress || data.dispatchFromGstin) && (
              <div className="space-y-0.5 pl-2">
                <div className="text-[9px] font-bold uppercase" style={{ color: accentCss }}>Dispatch From</div>
                <div className="font-bold text-slate-900">{data.dispatchFromName || data.sellerName}</div>
                {dispatchAddressDisplay && (
                  <div className="text-[9px] text-slate-600">{dispatchAddressDisplay}</div>
                )}
                {data.dispatchFromPhone && (
                  <div className="text-[9px] font-mono text-slate-700">Ph: {data.dispatchFromPhone}</div>
                )}
                {data.isGstActive && data.dispatchFromGstin && (
                  <div className="text-[9px] font-mono text-slate-700">GSTIN: {data.dispatchFromGstin}</div>
                )}
              </div>
            )}
          </div>

          {/* Items Table */}
          <div className="overflow-x-auto">
          <table className={`w-full text-left border-collapse ${tpl.layoutStyle === "billbook_grid" ? "border border-slate-700" : ""}`}>
            <thead
              style={{
                backgroundColor:
                  tpl.layoutStyle === "mybillbook_ornate" || tpl.layoutStyle === "billbook_grid"
                    ? softCss
                    : accentCss,
                color:
                  tpl.layoutStyle === "mybillbook_ornate" || tpl.layoutStyle === "billbook_grid"
                    ? darkCss
                    : "#ffffff",
              }}
            >
              <tr className="text-[9.5px] font-bold">
                <th className="p-1.5 text-center w-7">No</th>
                <th className="p-1.5">Items / Description</th>
                <th className="p-1.5 text-center">HSN</th>
                <th className="p-1.5 text-right">Qty.</th>
                <th className="p-1.5 text-right">Rate</th>
                <th className="p-1.5 text-right">Tax</th>
                <th className="p-1.5 text-right">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono text-[9.5px]">
              {data.items.map((it, idx) => (
                <tr key={idx} className={idx % 2 === 1 ? "bg-slate-50/60" : ""}>
                  <td className="p-1.5 text-center">{idx + 1}</td>
                  <td className="p-1.5 font-sans font-semibold text-slate-900 whitespace-pre-wrap break-words">{it.name}</td>
                  <td className="p-1.5 text-center">{it.hsnCode || "-"}</td>
                  <td className="p-1.5 text-right">{it.qty} {it.unit}</td>
                  <td className="p-1.5 text-right">{fmtInr(it.rate)}</td>
                  <td className="p-1.5 text-right">
                    <div>{fmtInr(it.taxAmt)}</div>
                    <div className="text-[8px] text-slate-500">({it.gstPct}%)</div>
                  </td>
                  <td className="p-1.5 text-right font-bold">{fmtInr(it.total)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot style={{ backgroundColor: softCss, color: darkCss }}>
              <tr className="font-bold text-[9.5px]">
                <td colSpan={3} className="p-1.5 uppercase">Subtotal</td>
                <td className="p-1.5 text-right font-mono">{Number(totalQty.toFixed(2))}</td>
                <td />
                <td className="p-1.5 text-right font-mono">{curSymbol}{fmtInr(totalItemTax)}</td>
                <td className="p-1.5 text-right font-mono">{curSymbol}{fmtInr(totalItemAmt)}</td>
              </tr>
            </tfoot>
          </table>
          </div>

          {/* HSN Summary */}
          {data.isGstActive && data.showHsnSummary !== false && data.items.length > 0 && (
            <div className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[9px] font-mono text-slate-600 flex flex-wrap justify-between gap-2">
              <span>HSN Summary: {Array.from(new Set(data.items.map((i) => i.hsnCode).filter(Boolean))).join(", ") || "NA"}</span>
              <span>Taxable: {curSymbol}{fmtInr(data.subtotal)} • Total GST: {curSymbol}{fmtInr(data.cgstTotal + data.sgstTotal + data.igstTotal + (data.cessTotal ?? 0))}</span>
            </div>
          )}

          {/* Bank Details + Totals */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1 items-start">
            <div className="space-y-1.5 text-[9.5px]">
              {data.showBankDetails !== false && bankLines.length > 0 && (
                <div>
                  <div className="font-bold text-slate-900 mb-0.5">Bank Details</div>
                  <div className="space-y-0.5 text-slate-600">
                    {bankLines.map((b) => (
                      <div key={b.k} className="grid grid-cols-3 gap-1">
                        <span className="font-medium text-slate-500">{b.k}</span>
                        <span className="col-span-2 font-mono font-semibold text-slate-800">{b.v}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div>
                <div className="text-[8.5px] font-bold uppercase" style={{ color: accentCss }}>Total Amount (in words)</div>
                <div className="font-medium text-slate-800">{data.amountInWords}</div>
              </div>
            </div>

            <div className="space-y-1 font-mono text-[9.5px]">
              <div className="flex justify-between">
                <span className="font-sans text-slate-600">Taxable Amount</span>
                <span>{curSymbol}{fmtInr(data.subtotal)}</span>
              </div>
              {data.isGstActive && (
                data.isInterState ? (
                  <div className="flex justify-between">
                    <span className="font-sans text-slate-600">IGST</span>
                    <span>{curSymbol}{fmtInr(data.igstTotal)}</span>
                  </div>
                ) : (
                  <>
                    <div className="flex justify-between">
                      <span className="font-sans text-slate-600">CGST</span>
                      <span>{curSymbol}{fmtInr(data.cgstTotal)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="font-sans text-slate-600">SGST</span>
                      <span>{curSymbol}{fmtInr(data.sgstTotal)}</span>
                    </div>
                  </>
                )
              )}
              {data.isGstActive && (data.cessTotal ?? 0) > 0.001 && (
                <div className="flex justify-between">
                  <span className="font-sans text-slate-600">Compensation Cess</span>
                  <span>{curSymbol}{fmtInr(data.cessTotal ?? 0)}</span>
                </div>
              )}
              {Math.abs(data.roundOff) > 0.001 && (
                <div className="flex justify-between">
                  <span className="font-sans text-slate-600">Round Off</span>
                  <span>{curSymbol}{data.roundOff.toFixed(2)}</span>
                </div>
              )}
              <div
                className="flex justify-between px-2 py-1 rounded font-extrabold text-xs"
                style={{ backgroundColor: softCss, color: darkCss }}
              >
                <span className="font-sans">Total Amount</span>
                <span>{curSymbol}{fmtInr(data.grandTotal)}</span>
              </div>
              {data.showBalanceLines && (
                <>
                  <div className="flex justify-between text-slate-600">
                    <span className="font-sans">Received Amount</span>
                    <span>{curSymbol}{fmtInr(data.receivedAmount ?? 0)}</span>
                  </div>
                  <div className="flex justify-between font-bold text-slate-900 border-t border-slate-200 pt-0.5">
                    <span className="font-sans">Current Balance</span>
                    <span>{curSymbol}{fmtInr((data.previousBalance ?? 0) + data.grandTotal - (data.receivedAmount ?? 0))}</span>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* 4-QR Suite Footer Strip (Left / Center / Right) */}
          {footerQrs.length > 0 && (
            <div className="border-t border-slate-200 pt-2.5 flex flex-wrap items-start justify-between gap-2">
              <div className="flex flex-wrap gap-2">
                {footerLeftQrs.map((q) => renderQrCard(q))}
              </div>
              <div className="flex flex-wrap gap-2 justify-center">
                {footerCenterQrs.map((q) => renderQrCard(q))}
              </div>
              <div className="flex flex-wrap gap-2 justify-end">
                {footerRightQrs.map((q) => renderQrCard(q))}
              </div>
            </div>
          )}

          {/* Terms & Signature Box */}
          <div className="border-t border-slate-200 pt-2.5 flex flex-wrap items-end justify-between gap-3">
            <div className="max-w-xs space-y-1 text-[8.5px] text-slate-500">
              <div className="italic">{data.footerDeclaration || data.terms}</div>
              {data.publicShareId && (
                <div className="font-mono font-bold" style={{ color: accentCss }}>
                  Smart Invoice ULID: {data.publicShareId}
                </div>
              )}
              {tpl.layoutStyle === "billbook_grid" && (
                <div className="font-bold text-slate-700">White-Original • Yellow-Duplicate • Pink-Triplicate</div>
              )}
            </div>
            {data.showSignature !== false && (
              <div
                className="rounded-lg border px-5 py-2 text-center min-w-[160px]"
                style={{ borderColor: borderCss }}
              >
                {data.signatureDataUrl ? (
                  <img src={data.signatureDataUrl} alt="Authorized Signature" className="h-10 mx-auto object-contain" />
                ) : (
                  <div className="h-8 border-b border-dashed border-slate-300" />
                )}
                <div className="text-[8.5px] font-bold text-slate-800 mt-1">Authorized Signatory</div>
                <div className="text-[8px] text-slate-500">For {data.sellerName}</div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
