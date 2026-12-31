"use client";

import { formatDateDdMmYy } from "@/lib/date-format";

import {
  Boxes,
  Building2,
  Calendar,
  Cloud,
  FileText,
  Landmark,
  PenTool,
  Plus,
  Receipt,
  Sparkles,
  Trash2,
  Truck,
  Edit3,
  Upload,
} from "lucide-react";
import {
  formatFullSellerAddress,
  formatSimpleAddress,
  getInvoiceTemplate,
  hexToRgbTuple,
  type PdfInvoiceData,
} from "@/lib/invoice-pdf";

export interface CanvasItemDisplayRow {
  id: string;
  description: string;
  extraDescription?: string;
  hsnCode: string;
  qty: number;
  unit: string;
  altQty?: number;
  altUnit?: string;
  rate: number;
  discountPct: number;
  gstPct: number;
  cessPct?: number;
  taxableValue: number;
  taxAmt: number;
  lineTotal: number;
  isRcm?: boolean;
  godown?: string;
}

export interface CanvasAdditionalRow {
  id: string;
  label: string;
  kind: "CHARGE" | "DISCOUNT";
  amount: number;
  gstPct: number;
}

export interface MyBillBookInvoiceCanvasProps {
  isSales: boolean;
  isGstActive: boolean;
  pdfData: PdfInvoiceData;
  items: CanvasItemDisplayRow[];
  additionalCharges: CanvasAdditionalRow[];
  currencySymbol: string;
  partyPhone?: string;
  partyState?: string;
  shipToName?: string;
  shipToAddress?: string;
  dispatchFromName?: string;
  dispatchFromAddress?: string;
  dispatchFromGstin?: string;
  dispatchFromState?: string;
  dispatchFromPincode?: string;
  poRefNo?: string;
  vehicleNo?: string;
  driverMobile?: string;
  lrNo?: string;
  ewayBillNo?: string;
  ewayValidUntil?: string;
  irnNo?: string;
  irnAckNo?: string;
  seriesName?: string;
  attachedFilesCount?: number;
  grandTotalWords: string;
  tdsAmount?: number;
  packingListEnabled?: boolean;
  packingListSummary?: string;
  onEditPackingList?: () => void;
  onEditParty: () => void;
  onEditBillDetails: () => void;
  onAddItem: () => void;
  onEditItem: (index: number) => void;
  onDeleteItem: (id: string) => void;
  onEditCharges: () => void;
  onEditFooter: () => void;
  onUploadClick?: () => void;
  onOpenDesigner?: () => void;
  onOpenEwayBill?: () => void;
  onSaveDraft?: () => void;
  onSaveAndNew?: () => void;
  onSave?: () => void;
  saving?: boolean;
}

function fmtInr(n: number): string {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function cleanUnitText(raw?: string): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u001F\u007F]+/g, "")
    .replace(/\bnot applicable\b/gi, "")
    .trim();
}

/**
 * WYSIWYG Interactive Invoice Entry Canvas.
 * Renders directly in the user's chosen/designed invoice format (colors, borders, logo, copy badge, bank, signature).
 * Clicking any zone (Party, Bill Details, Item row, Charges, Bank/Terms/Vehicle) opens its structured editor popup,
 * keeping the canvas clean like real printed invoice paper while preserving 100% of ERP power features.
 */
export function MyBillBookInvoiceCanvas({
  isSales,
  isGstActive,
  pdfData,
  items,
  additionalCharges,
  currencySymbol,
  partyPhone,
  partyState,
  shipToName,
  shipToAddress,
  dispatchFromName,
  dispatchFromAddress,
  dispatchFromGstin,
  dispatchFromState,
  dispatchFromPincode,
  poRefNo,
  vehicleNo,
  driverMobile,
  lrNo,
  ewayBillNo,
  ewayValidUntil,
  irnNo,
  irnAckNo,
  seriesName,
  attachedFilesCount = 0,
  grandTotalWords,
  tdsAmount = 0,
  packingListEnabled = false,
  packingListSummary = "",
  onEditPackingList,
  onEditParty,
  onEditBillDetails,
  onAddItem,
  onEditItem,
  onDeleteItem,
  onEditCharges,
  onEditFooter,
  onUploadClick,
  onOpenDesigner,
  onOpenEwayBill,
  onSaveDraft,
  onSaveAndNew,
  onSave,
  saving = false,
}: MyBillBookInvoiceCanvasProps) {
  const tpl = pdfData.customTemplateSpec ?? getInvoiceTemplate(pdfData.format);
  const accentRgb = pdfData.accentHex ? hexToRgbTuple(pdfData.accentHex, tpl.accentRgb) : tpl.accentRgb;
  const darkRgb = pdfData.darkHex ? hexToRgbTuple(pdfData.darkHex, tpl.darkRgb) : tpl.darkRgb;
  const softRgb = pdfData.softBgHex ? hexToRgbTuple(pdfData.softBgHex, tpl.softBgRgb) : tpl.softBgRgb;
  const borderRgb = pdfData.borderColorHex
    ? hexToRgbTuple(pdfData.borderColorHex, accentRgb)
    : tpl.defaultBorderHex
      ? hexToRgbTuple(tpl.defaultBorderHex, accentRgb)
      : accentRgb;

  const accentCss = `rgb(${accentRgb.join(",")})`;
  const darkCss = `rgb(${darkRgb.join(",")})`;
  const softCss = `rgb(${softRgb.join(",")})`;
  const borderCss = `rgb(${borderRgb.join(",")})`;

  const nonEmptyItemsWithIndex = items
    .map((it, originalIndex) => ({ it, originalIndex }))
    .filter(({ it }) => it.description.trim() || it.rate > 0 || it.taxableValue > 0);
  const nonEmptyItems = nonEmptyItemsWithIndex.map((x) => x.it);
  const hasParty = Boolean(pdfData.partyName && pdfData.partyName.trim() && pdfData.partyName !== "Cash / Walk-in Customer");
  const totalQty = nonEmptyItems.reduce((s, r) => s + r.qty, 0);
  const totalTax = pdfData.cgstTotal + pdfData.sgstTotal + pdfData.igstTotal;

  // HSN + GST Rate-Wise Analysis Summary
  const hsnRateSummary = (() => {
    const map = new Map<
      string,
      { hsn: string; gstPct: number; taxable: number; cgst: number; sgst: number; igst: number; totalTax: number }
    >();
    const isInter = pdfData.igstTotal > 0;
    for (const it of nonEmptyItems) {
      const hsn = (it.hsnCode || "—").trim() || "—";
      const rate = Number(it.gstPct || 0);
      const key = `${hsn}__${rate}`;
      const cur = map.get(key) ?? { hsn, gstPct: rate, taxable: 0, cgst: 0, sgst: 0, igst: 0, totalTax: 0 };
      cur.taxable += Number(it.taxableValue || 0);
      const tx = Number(it.taxAmt || 0);
      if (isInter) cur.igst += tx;
      else {
        cur.cgst += tx / 2;
        cur.sgst += tx / 2;
      }
      cur.totalTax += tx;
      map.set(key, cur);
    }
    return Array.from(map.values());
  })();

  const clickableZone =
    "group relative rounded-lg transition-all cursor-pointer hover:ring-2 hover:ring-indigo-400/70 hover:bg-indigo-50/25 focus:outline-none focus:ring-2 focus:ring-[#4c3cce]";

  return (
    <div className="space-y-3">
      {/* Subtle WYSIWYG Helper Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50/60 px-3.5 py-2 text-[11px] text-indigo-950">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-[#4c3cce]" />
          <span className="font-bold">Visual Invoice Mode:</span>
          <span className="text-indigo-800">
            Click <strong>Party</strong>, <strong>Bill Details / Vehicle No.</strong>, <strong>+ Add Item</strong>, or <strong>Footer</strong> directly on the invoice below. After saving, you see the exact finished bill.
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {irnNo && (
            <span
              className="inline-flex items-center gap-1 rounded-md border border-emerald-400 bg-emerald-50 px-2 py-1 text-[10px] font-mono font-bold text-emerald-900"
              title={irnNo}
            >
              IRN: {irnNo.slice(0, 14)}…{irnAckNo ? ` (Ack ${irnAckNo})` : ""}
            </span>
          )}
          {onOpenEwayBill && (
            <button
              type="button"
              onClick={onOpenEwayBill}
              className="inline-flex items-center gap-1 rounded-md border border-amber-400 bg-amber-50 px-2.5 py-1 text-[10px] font-bold text-amber-950 hover:bg-amber-100"
              title="Open E-Way Bill Part-A & Part-B (Dispatch From, Ship To, Vehicle No., Driver Mobile)"
            >
              <Truck className="h-3 w-3" />
              {ewayBillNo ? `E-Way: ${ewayBillNo}` : "E-Way Bill (Part-A/B)"}
            </button>
          )}
          {onEditPackingList && (
            <button
              type="button"
              onClick={onEditPackingList}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-bold transition ${
                packingListEnabled
                  ? "border-emerald-400 bg-emerald-50 text-emerald-900"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
              }`}
              title="Optional nested n × n × n Packing List (Carton → Packet → Pouch → Pcs)"
            >
              <Boxes className="h-3 w-3" />
              {packingListEnabled
                ? `Packing: ${packingListSummary || "ON"}`
                : "Packing List (Off)"}
            </button>
          )}
          {onUploadClick && (
            <button
              type="button"
              onClick={onUploadClick}
              className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-white px-2 py-1 text-[10px] font-bold text-emerald-800 hover:bg-emerald-50"
            >
              <Upload className="h-3 w-3" /> Upload PDF / Img
            </button>
          )}
          {onOpenDesigner && (
            <button
              type="button"
              onClick={onOpenDesigner}
              className="inline-flex items-center gap-1 rounded-md border border-indigo-300 bg-white px-2 py-1 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-50"
            >
              <FileText className="h-3 w-3" /> Customize Design
            </button>
          )}
        </div>
      </div>

      {/* Exact Template WYSIWYG Sheet */}
      <div
        className="mx-auto w-full max-w-4xl rounded-md border-2 bg-white shadow-xl overflow-hidden text-xs text-slate-900"
        style={{
          backgroundColor: pdfData.pageBgHex || "#ffffff",
          borderColor: borderCss,
          borderLeftWidth: tpl.layoutStyle === "sidebar_accent" ? 10 : undefined,
          borderLeftColor: tpl.layoutStyle === "sidebar_accent" ? accentCss : undefined,
        }}
      >
        {/* Top Seller Header Band */}
        <div
          className="px-5 py-4 flex flex-wrap items-start justify-between gap-4 border-b-2"
          style={{
            backgroundColor: tpl.layoutStyle === "banner" ? accentCss : softCss,
            color: tpl.layoutStyle === "banner" ? "#ffffff" : darkCss,
            borderBottomColor: accentCss,
          }}
        >
          <div className="flex items-start gap-3 min-w-[220px]">
            {pdfData.showLogo !== false && pdfData.logoDataUrl ? (
              <img
                src={pdfData.logoDataUrl}
                alt="Logo"
                className="h-14 w-14 rounded bg-white border border-slate-200 object-contain p-1 shrink-0"
              />
            ) : (
              <div
                className="h-12 w-12 rounded-lg flex items-center justify-center shrink-0 border"
                style={{
                  backgroundColor: tpl.layoutStyle === "banner" ? "rgba(255,255,255,0.18)" : "#ffffff",
                  borderColor: tpl.layoutStyle === "banner" ? "rgba(255,255,255,0.4)" : borderCss,
                }}
              >
                <Building2 className="h-6 w-6" />
              </div>
            )}
            <div className="space-y-0.5">
              <div className="text-base font-extrabold tracking-tight leading-snug">
                {pdfData.sellerName}
              </div>
              {formatFullSellerAddress(pdfData) ? (
                <div className="text-[11px] opacity-95 max-w-md leading-snug">{formatFullSellerAddress(pdfData)}</div>
              ) : isGstActive ? (
                <div className="inline-flex items-center rounded border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-800">
                  Address Missing (CGST Rule 46(a)) — click Footer to add Company Address
                </div>
              ) : (
                <div className="text-[10px] opacity-75 italic">Reg. Office Address: configure in Company / Bill Details</div>
              )}
              {(() => {
                const sellerMeta = [
                  isGstActive ? `GSTIN: ${pdfData.sellerGstin || "Active"}` : "",
                  isGstActive && pdfData.sellerState ? `State: ${pdfData.sellerState}` : "",
                  pdfData.sellerPhone ? `Ph: ${pdfData.sellerPhone}` : "",
                  pdfData.sellerEmail || "",
                ].filter(Boolean);
                if (sellerMeta.length === 0) return null;
                return (
                  <div className="text-[10.5px] font-mono opacity-90 pt-0.5">
                    {sellerMeta.join(" • ")}
                  </div>
                );
              })()}
            </div>
          </div>

          <div className="text-right space-y-1">
            <div className="text-sm font-black uppercase tracking-wider">
              {pdfData.docTitle || (isSales ? "TAX INVOICE" : "PURCHASE BILL")}
            </div>
            <div className="inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[9.5px] font-bold bg-white/90 text-slate-800 border-slate-300">
              {pdfData.copyBadge || "ORIGINAL FOR RECIPIENT"}
              {seriesName ? ` • ${seriesName}` : ""}
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 sm:p-5 space-y-4">
          {/* Interactive Row 1: Bill To (Party)  |  Invoice Meta & Vehicle No. */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            {/* PARTY ZONE */}
            <button
              type="button"
              onClick={onEditParty}
              className={`md:col-span-7 text-left border-2 border-dashed p-3.5 ${clickableZone} ${
                hasParty ? "border-slate-300 bg-white" : "border-indigo-400 bg-indigo-50/40"
              }`}
              title="Click to edit Party Name, GSTIN, Address, Ship To & PO / Order No."
            >
              <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-[#4c3cce] px-2 py-0.5 text-[9.5px] font-bold text-white opacity-90 group-hover:opacity-100">
                <Edit3 className="h-2.5 w-2.5" /> {hasParty ? "Edit Party" : "Add Party"}
              </span>
              <div className="text-[10px] font-extrabold uppercase tracking-wider mb-1" style={{ color: accentCss }}>
                {isSales ? "Bill To (Customer)" : "Bill From (Supplier)"}
              </div>
              {hasParty ? (
                <div className="space-y-0.5 pr-16">
                  <div className="text-sm font-extrabold text-slate-900">{pdfData.partyName}</div>
                  {(() => {
                    const billAddr = formatSimpleAddress(pdfData.partyAddress, partyState, pdfData.partyPincode);
                    return billAddr ? (
                      <div className="text-[11px] text-slate-600 leading-snug">{billAddr}</div>
                    ) : null;
                  })()}
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px] font-mono text-slate-700 pt-0.5">
                    {isGstActive && <span>GSTIN: {pdfData.partyGstin || "Unregistered"}</span>}
                    {isGstActive && partyState && <span>POS: {partyState}</span>}
                    {partyPhone && <span>Ph: {partyPhone}</span>}
                  </div>
                  {(shipToName || shipToAddress) && (() => {
                    const shipAddr = formatSimpleAddress(
                      shipToAddress || pdfData.partyAddress,
                      pdfData.shipToState || partyState,
                      pdfData.shipToPincode || pdfData.partyPincode
                    );
                    return (
                      <div className="text-[10px] text-slate-600 pt-1 border-t border-slate-100 mt-1">
                        <strong>Ship To:</strong> {shipToName}{shipAddr ? ` — ${shipAddr}` : ""}
                      </div>
                    );
                  })()}
                  {(dispatchFromName || dispatchFromAddress || dispatchFromGstin || dispatchFromPincode) && (() => {
                    const dispAddr = formatSimpleAddress(dispatchFromAddress, dispatchFromState, dispatchFromPincode);
                    return (
                      <div className="text-[10px] text-indigo-800 pt-1 border-t border-indigo-100 mt-1">
                        <strong>Dispatch From:</strong>{" "}
                        {dispatchFromName || pdfData.sellerName}
                        {dispAddr ? ` — ${dispAddr}` : ""}
                        {isGstActive && dispatchFromGstin ? ` (GSTIN: ${dispatchFromGstin})` : ""}
                      </div>
                    );
                  })()}
                </div>
              ) : (
                <div className="py-3 text-center">
                  <div className="text-sm font-bold text-[#4c3cce]">+ Click to Select or Create {isSales ? "Customer" : "Supplier"}</div>
                  <div className="text-[10.5px] text-slate-500 mt-0.5">Name, GSTIN / PAN auto-lookup, Address, Ship To &amp; PO / Order No.</div>
                </div>
              )}
            </button>

            {/* BILL DETAILS + VEHICLE NO ZONE */}
            <button
              type="button"
              onClick={onEditBillDetails}
              className={`md:col-span-5 text-left border-2 border-dashed border-slate-300 bg-slate-50/60 p-3.5 ${clickableZone}`}
              title="Click to edit Invoice No., Date, Due Date, PO/Order No., Vehicle No., E-Way & Currency"
            >
              <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-slate-800 px-2 py-0.5 text-[9.5px] font-bold text-white opacity-85 group-hover:opacity-100">
                <Calendar className="h-2.5 w-2.5" /> Bill Details
              </span>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 pr-4 text-[11px]">
                <div>
                  <div className="text-[9.5px] font-bold uppercase text-slate-500">Invoice No.</div>
                  <div className="font-mono font-extrabold text-slate-900">{pdfData.invoiceNumber || "Auto"}</div>
                </div>
                <div>
                  <div className="text-[9.5px] font-bold uppercase text-slate-500">Date</div>
                  <div className="font-mono font-semibold text-slate-800">{formatDateDdMmYy(pdfData.invoiceDate)}</div>
                </div>
                <div>
                  <div className="text-[9.5px] font-bold uppercase text-slate-500">Due Date</div>
                  <div className="font-mono text-slate-700">{formatDateDdMmYy(pdfData.dueDate, "—")}</div>
                </div>
                <div>
                  <div className="text-[9.5px] font-bold uppercase text-slate-500">PO / Order No.</div>
                  <div className="font-mono text-slate-700 truncate">{poRefNo || "Click to add"}</div>
                </div>
                <div>
                  <div className="text-[9.5px] font-bold uppercase text-slate-500 flex items-center gap-1">
                    <Truck className="h-2.5 w-2.5" /> Vehicle No.
                  </div>
                  <div className={`font-mono font-bold ${vehicleNo ? "text-emerald-800" : "text-[#4c3cce]"}`}>
                    {vehicleNo || "+ Add Vehicle No."}
                  </div>
                </div>
                <div>
                  <div className="text-[9.5px] font-bold uppercase text-slate-500">LR / E-Way / Driver</div>
                  <div className="font-mono text-slate-700 truncate">
                    {ewayBillNo || lrNo || (driverMobile ? `Mob: ${driverMobile}` : "Optional")}
                  </div>
                  {driverMobile && (ewayBillNo || lrNo) && (
                    <div className="font-mono text-[9.5px] text-emerald-700">Driver: {driverMobile}</div>
                  )}
                </div>
                {isGstActive && (
                  <>
                    <div>
                      <div className="text-[9.5px] font-bold uppercase text-slate-500">Reverse Charge</div>
                      <div className="font-mono font-semibold text-slate-800">{pdfData.isRcm ? "Yes (RCM)" : "No"}</div>
                    </div>
                    <div>
                      <div className="text-[9.5px] font-bold uppercase text-slate-500">Place of Supply</div>
                      <div className="font-mono text-slate-800 truncate">{pdfData.placeOfSupply || partyState || "—"}</div>
                    </div>
                    {(ewayValidUntil || irnNo) && (
                      <div className="col-span-2 pt-1 mt-0.5 border-t border-slate-200 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[9.5px] font-mono">
                        {ewayValidUntil && (
                          <span className="text-amber-900 font-semibold">EWB Valid: {ewayValidUntil}</span>
                        )}
                        {irnNo && (
                          <span className="text-emerald-800 font-bold truncate max-w-full" title={irnNo}>
                            IRN: {irnNo.slice(0, 18)}…{irnAckNo ? ` • Ack: ${irnAckNo}` : ""}
                          </span>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </button>
          </div>

          {/* Interactive Row 2: Exact Invoice Items Table */}
          <div className="rounded-lg border overflow-hidden" style={{ borderColor: borderCss }}>
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] text-left">
                <thead style={{ backgroundColor: accentCss, color: "#ffffff" }}>
                  <tr>
                    <th className="px-2.5 py-2 font-bold w-8">#</th>
                    <th className="px-2.5 py-2 font-bold">Items / Services</th>
                    {isGstActive && <th className="px-2 py-2 font-bold w-20">HSN/SAC</th>}
                    <th className="px-2 py-2 font-bold text-right w-20">Qty</th>
                    <th className="px-2 py-2 font-bold text-right w-24">Rate ({currencySymbol})</th>
                    {isGstActive && <th className="px-2 py-2 font-bold text-right w-20">GST</th>}
                    <th className="px-2.5 py-2 font-bold text-right w-28">Amount ({currencySymbol})</th>
                    <th className="px-2 py-2 w-14 text-right"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {nonEmptyItems.length === 0 ? (
                    <tr>
                      <td colSpan={isGstActive ? 8 : 6} className="px-4 py-7 text-center">
                        <button
                          type="button"
                          onClick={onAddItem}
                          className="inline-flex items-center gap-2 rounded-xl border-2 border-dashed border-indigo-400 bg-indigo-50/60 px-6 py-3 text-xs font-extrabold text-[#4c3cce] hover:bg-indigo-100/70 transition"
                        >
                          <Plus className="h-4 w-4" /> Click to Add Item / Service (Name, Qty, Unit, Rate, HSN &amp; GST Popup)
                        </button>
                      </td>
                    </tr>
                  ) : (
                    nonEmptyItemsWithIndex.map(({ it, originalIndex }, idx) => (
                      <tr
                        key={it.id}
                        onClick={() => onEditItem(originalIndex)}
                        className="hover:bg-indigo-50/50 cursor-pointer transition group"
                        title="Click row to edit Item, Rate, Qty, Discount, HSN, GST or Godown"
                      >
                        <td className="px-2.5 py-2 font-mono text-slate-500">{idx + 1}</td>
                        <td className="px-2.5 py-2">
                          <div className="font-bold text-slate-900 group-hover:text-[#4c3cce]">{it.description}</div>
                          {(it.extraDescription || it.godown) && (
                            <div className="text-[10px] text-slate-600 whitespace-pre-wrap break-words max-w-md leading-snug mt-0.5">
                              {it.extraDescription || ""}
                              {it.godown && it.godown !== "Main Location" ? `${it.extraDescription ? " • " : ""}${it.godown}` : ""}
                            </div>
                          )}
                        </td>
                        {isGstActive && (
                          <td className="px-2 py-2 font-mono text-slate-700">{it.hsnCode || "—"}</td>
                        )}
                        <td className="px-2 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                          {it.qty} {cleanUnitText(it.unit)}
                          {it.altQty && cleanUnitText(it.altUnit) ? (
                            <div className="text-[9px] text-slate-400">{it.altQty} {cleanUnitText(it.altUnit)}</div>
                          ) : null}
                        </td>
                        <td className="px-2 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                          {fmtInr(it.rate)}
                          {it.discountPct > 0 && (
                            <div className="text-[9px] text-rose-600">-{it.discountPct}%</div>
                          )}
                        </td>
                        {isGstActive && (
                          <td className="px-2 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                            <div>{it.gstPct}%</div>
                            <div className="text-[9px] text-slate-500">{currencySymbol}{fmtInr(it.taxAmt)}</div>
                          </td>
                        )}
                        <td className="px-2.5 py-2 text-right font-mono font-bold tabular-nums text-slate-900 whitespace-nowrap">
                          {fmtInr(it.lineTotal)}
                        </td>
                        <td className="px-2 py-2 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={() => onDeleteItem(it.id)}
                            className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                            title="Delete row"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                <tfoot style={{ backgroundColor: softCss }} className="border-t-2 font-bold" >
                  <tr>
                    <td colSpan={isGstActive ? 3 : 2} className="px-2.5 py-2">
                      <button
                        type="button"
                        onClick={onAddItem}
                        className="inline-flex items-center gap-1 rounded-md bg-white border border-indigo-300 px-2.5 py-1 text-[10.5px] font-bold text-[#4c3cce] hover:bg-indigo-50"
                      >
                        <Plus className="h-3 w-3" /> Add Item / Service
                      </button>
                    </td>
                    <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-700">{Number(totalQty.toFixed(4))}</td>
                    <td className="px-2 py-2 text-right text-[10px] text-slate-500">Taxable: {fmtInr(pdfData.subtotal)}</td>
                    {isGstActive && (
                      <td className="px-2 py-2 text-right font-mono tabular-nums text-slate-800">
                        {currencySymbol}{fmtInr(totalTax)}
                      </td>
                    )}
                    <td className="px-2.5 py-2 text-right font-mono tabular-nums text-slate-900">
                      {currencySymbol}{fmtInr(pdfData.grandTotal)}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>

          {/* GST Analysis Summary (HSN & GST Rate-Wise Taxable Value) */}
          {isGstActive && hsnRateSummary.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/50 overflow-hidden">
              <div className="px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-[10px] font-extrabold uppercase tracking-wider text-slate-700">
                <span>GST Analysis Summary (HSN / SAC &amp; Rate-Wise)</span>
                <span className="font-mono text-slate-500">Taxable + Tax Breakdown</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-[10.5px] text-left">
                  <thead className="text-[9.5px] uppercase text-slate-500 border-b border-slate-200 bg-white">
                    <tr>
                      <th className="px-2.5 py-1.5 font-bold">HSN / SAC</th>
                      <th className="px-2 py-1.5 font-bold text-right">GST %</th>
                      <th className="px-2 py-1.5 font-bold text-right">Taxable Value ({currencySymbol})</th>
                      {pdfData.igstTotal > 0 ? (
                        <th className="px-2 py-1.5 font-bold text-right">IGST ({currencySymbol})</th>
                      ) : (
                        <>
                          <th className="px-2 py-1.5 font-bold text-right">CGST ({currencySymbol})</th>
                          <th className="px-2 py-1.5 font-bold text-right">SGST ({currencySymbol})</th>
                        </>
                      )}
                      <th className="px-2.5 py-1.5 font-bold text-right">Total Tax ({currencySymbol})</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 bg-white font-mono tabular-nums">
                    {hsnRateSummary.map((row) => (
                      <tr key={`${row.hsn}_${row.gstPct}`}>
                        <td className="px-2.5 py-1.5 font-semibold text-slate-800">{row.hsn}</td>
                        <td className="px-2 py-1.5 text-right">{row.gstPct}%</td>
                        <td className="px-2 py-1.5 text-right">{fmtInr(row.taxable)}</td>
                        {pdfData.igstTotal > 0 ? (
                          <td className="px-2 py-1.5 text-right">{fmtInr(row.igst)}</td>
                        ) : (
                          <>
                            <td className="px-2 py-1.5 text-right">{fmtInr(row.cgst)}</td>
                            <td className="px-2 py-1.5 text-right">{fmtInr(row.sgst)}</td>
                          </>
                        )}
                        <td className="px-2.5 py-1.5 text-right font-bold text-slate-900">{fmtInr(row.totalTax)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Interactive Row 3: Bank/Terms/Notes/Attachments  |  Totals & Charges */}
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            {/* FOOTER / BANK / TERMS / ATTACH */}
            <button
              type="button"
              onClick={onEditFooter}
              className={`md:col-span-7 text-left border-2 border-dashed border-slate-300 bg-slate-50/50 p-3.5 space-y-2 ${clickableZone}`}
              title="Click to edit Narration, Bank Details, Terms, Transport, E-Way or Attach PDF/Bill"
            >
              <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-slate-700 px-2 py-0.5 text-[9.5px] font-bold text-white opacity-80 group-hover:opacity-100">
                <Landmark className="h-2.5 w-2.5" /> Notes / Bank / Files
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-5">
                <div>
                  <div className="text-[9.5px] font-bold uppercase text-slate-500 mb-0.5">Bank Details</div>
                  {pdfData.bankAccountNo ? (
                    <div className="text-[10.5px] text-slate-700 leading-snug font-mono">
                      <div>{pdfData.bankName}{pdfData.bankBranch ? `, ${pdfData.bankBranch}` : ""}</div>
                      {pdfData.bankHolderName && <div>A/C Name: {pdfData.bankHolderName}</div>}
                      <div>A/C: {pdfData.bankAccountNo}</div>
                      <div>IFSC: {pdfData.bankIfsc}</div>
                      {pdfData.upiId && <div>UPI: {pdfData.upiId}</div>}
                    </div>
                  ) : (
                    <div className="text-[10px] text-rose-600 font-semibold">Click here to add Bank Name, A/C No., IFSC &amp; UPI ID for direct payment</div>
                  )}
                  <div className="mt-1.5 flex flex-wrap gap-1 text-[9px] font-bold">
                    {pdfData.showQrCompanyInfo !== false && (
                      <span className="rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[#4c3cce]">Bill+Bank QR</span>
                    )}
                    {pdfData.showQrPayment !== false && pdfData.upiId && (
                      <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-emerald-800">UPI QR</span>
                    )}
                    {pdfData.showQrEinvoice !== false && irnNo && (
                      <span className="rounded bg-emerald-100 border border-emerald-300 px-1.5 py-0.5 text-emerald-900">IRN QR</span>
                    )}
                    {pdfData.showQrEway !== false && ewayBillNo && (
                      <span className="rounded bg-amber-50 border border-amber-300 px-1.5 py-0.5 text-amber-900">EWB QR</span>
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-[9.5px] font-bold uppercase text-slate-500 mb-0.5">Description / Notes &amp; Terms</div>
                  <div className="text-[10.5px] text-slate-700 whitespace-pre-wrap break-words">
                    {pdfData.notes || "Click to add Description / Remarks"}
                  </div>
                  {pdfData.terms && (
                    <div className="text-[9.5px] text-slate-500 mt-1 line-clamp-2">{pdfData.terms}</div>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-slate-200 text-[10px] font-semibold">
                <span className="inline-flex items-center gap-1 text-slate-700">
                  <Cloud className="h-3 w-3 text-[#4c3cce]" />
                  {attachedFilesCount > 0 ? `${attachedFilesCount} Bill PDF/Doc Attached` : "Attach Supporting Bill PDF"}
                </span>
                {packingListEnabled && (
                  <span className="inline-flex items-center gap-1 rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-emerald-800">
                    <Boxes className="h-3 w-3" /> {packingListSummary || "Packing List Ready"}
                  </span>
                )}
                {pdfData.signatureDataUrl && (
                  <span className="inline-flex items-center gap-1 text-emerald-700">
                    <PenTool className="h-3 w-3" /> Authorised Signatory Ready
                  </span>
                )}
              </div>
            </button>

            {/* CHARGES & TOTALS */}
            <button
              type="button"
              onClick={onEditCharges}
              className={`md:col-span-5 text-left border-2 border-dashed border-slate-300 bg-white p-3.5 space-y-1.5 ${clickableZone}`}
              title="Click to add Additional Charges (Freight/Packing), Discounts, TDS or Round-off"
            >
              <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-full bg-indigo-700 px-2 py-0.5 text-[9.5px] font-bold text-white opacity-80 group-hover:opacity-100">
                <Receipt className="h-2.5 w-2.5" /> + Charges / TDS
              </span>
              <div className="pt-3 space-y-1 text-[11px]">
                <div className="flex justify-between">
                  <span className="text-slate-600">Subtotal / Taxable</span>
                  <span className="font-mono font-semibold tabular-nums">{currencySymbol}{fmtInr(pdfData.subtotal)}</span>
                </div>
                {additionalCharges.filter((a) => a.amount > 0).map((a) => (
                  <div key={a.id} className="flex justify-between text-[10.5px]">
                    <span className="text-slate-600">{a.label} ({a.kind === "DISCOUNT" ? "-" : "+"})</span>
                    <span className={`font-mono tabular-nums ${a.kind === "DISCOUNT" ? "text-rose-600" : ""}`}>
                      {a.kind === "DISCOUNT" ? "-" : "+"}{currencySymbol}{fmtInr(a.amount)}
                    </span>
                  </div>
                ))}
                {isGstActive && pdfData.igstTotal > 0 && (
                  <div className="flex justify-between">
                    <span className="text-slate-600">IGST</span>
                    <span className="font-mono tabular-nums">{currencySymbol}{fmtInr(pdfData.igstTotal)}</span>
                  </div>
                )}
                {isGstActive && pdfData.cgstTotal > 0 && (
                  <>
                    <div className="flex justify-between">
                      <span className="text-slate-600">CGST</span>
                      <span className="font-mono tabular-nums">{currencySymbol}{fmtInr(pdfData.cgstTotal)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">SGST</span>
                      <span className="font-mono tabular-nums">{currencySymbol}{fmtInr(pdfData.sgstTotal)}</span>
                    </div>
                  </>
                )}
                {isGstActive && (pdfData.cessTotal ?? 0) > 0.001 && (
                  <div className="flex justify-between">
                    <span className="text-slate-600">Compensation Cess</span>
                    <span className="font-mono tabular-nums">{currencySymbol}{fmtInr(pdfData.cessTotal ?? 0)}</span>
                  </div>
                )}
                {Math.abs(pdfData.roundOff) > 0.001 && (
                  <div className="flex justify-between text-[10.5px]">
                    <span className="text-slate-500">Round Off</span>
                    <span className="font-mono tabular-nums">{pdfData.roundOff >= 0 ? "+" : ""}{fmtInr(pdfData.roundOff)}</span>
                  </div>
                )}
                {tdsAmount > 0 && (
                  <div className="flex justify-between text-[10.5px] text-amber-800">
                    <span>TDS Deducted</span>
                    <span className="font-mono tabular-nums">-{currencySymbol}{fmtInr(tdsAmount)}</span>
                  </div>
                )}
                <div
                  className="flex justify-between items-center pt-2 mt-1 border-t-2 text-sm font-black"
                  style={{ borderTopColor: accentCss, color: darkCss }}
                >
                  <span>Grand Total</span>
                  <span className="font-mono tabular-nums">{currencySymbol}{fmtInr(pdfData.grandTotal)}</span>
                </div>
                <div className="text-[9.5px] text-slate-500 text-right leading-tight">{grandTotalWords}</div>
              </div>
            </button>
          </div>
        </div>
      </div>

      {/* Clean Sticky Save Bar */}
      {(onSave || onSaveAndNew || onSaveDraft || onOpenEwayBill) && (
        <div className="mx-auto w-full max-w-4xl flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 shadow-sm">
          <div className="flex flex-wrap items-center gap-2">
            {irnNo && (
            <span
              className="inline-flex items-center gap-1 rounded-md border border-emerald-400 bg-emerald-50 px-2 py-1 text-[10px] font-mono font-bold text-emerald-900"
              title={irnNo}
            >
              IRN: {irnNo.slice(0, 14)}…{irnAckNo ? ` (Ack ${irnAckNo})` : ""}
            </span>
          )}
          {onOpenEwayBill && (
              <button
                type="button"
                onClick={onOpenEwayBill}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-amber-50 px-3.5 py-2 text-xs font-bold text-amber-950 hover:bg-amber-100"
              >
                <Truck className="h-3.5 w-3.5" />
                {ewayBillNo ? `E-Way: ${ewayBillNo}` : "E-Way Bill (Part-A/B)"}
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
          {onSaveDraft && (
            <button
              type="button"
              disabled={saving}
              onClick={onSaveDraft}
              className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Save Draft
            </button>
          )}
          {onSaveAndNew && (
            <button
              type="button"
              disabled={saving}
              onClick={onSaveAndNew}
              className="rounded-lg border border-[#4c3cce] bg-indigo-50 px-4 py-2 text-xs font-bold text-[#4c3cce] hover:bg-indigo-100 disabled:opacity-50"
            >
              Save &amp; New Invoice
            </button>
          )}
          {onSave && (
            <button
              type="button"
              disabled={saving}
              onClick={onSave}
              className="rounded-lg bg-[#4c3cce] px-5 py-2 text-xs font-bold text-white shadow-sm hover:bg-[#3f31b8] disabled:opacity-50"
            >
              {saving ? "Saving..." : `Save ${isSales ? "Sales Invoice" : "Purchase Bill"} & Preview`}
            </button>
          )}
          </div>
        </div>
      )}
    </div>
  );
}
