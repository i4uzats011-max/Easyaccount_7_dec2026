"use client";

import { useMemo, useState } from "react";
import { Check, Download, FileText, ImagePlus, Layout, Palette, Save } from "lucide-react";
import type { Entity } from "@/db/schema";
import { parseEntityFeatures, type InvoiceFormatConfig } from "@/lib/features";
import { downloadBeautifulInvoicePdf, INVOICE_TEMPLATE_CATALOG } from "@/lib/invoice-pdf";

interface InvoiceDesignerPanelProps {
  tenantId: string;
  entities: Entity[];
  selectedEntityId: string;
  onSelectEntityId: (id: string) => void;
  onReloadWorkspace: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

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

  const industries = useMemo(
    () => ["All Industries", ...Array.from(new Set(INVOICE_TEMPLATE_CATALOG.map((t) => t.industry)))],
    []
  );
  const [industryFilter, setIndustryFilter] = useState("All Industries");
  const [selectedTemplateId, setSelectedTemplateId] = useState(
    currentFlags.invoiceFormatConfig?.defaultTemplateId || "modern"
  );
  const [logoDataUrl, setLogoDataUrl] = useState(
    currentFlags.logoDataUrl || currentFlags.invoiceFormatConfig?.logoDataUrl || ""
  );
  const [logoPosition, setLogoPosition] = useState<"LEFT" | "CENTER" | "RIGHT">(
    currentFlags.invoiceFormatConfig?.logoPosition || "LEFT"
  );
  const [signatureDataUrl, setSignatureDataUrl] = useState(currentFlags.signatureDataUrl || "");
  const [showHsnSummary, setShowHsnSummary] = useState(currentFlags.invoiceFormatConfig?.showHsnSummary ?? true);
  const [showBankDetails, setShowBankDetails] = useState(currentFlags.invoiceFormatConfig?.showBankDetails ?? true);
  const [showSignature, setShowSignature] = useState(currentFlags.invoiceFormatConfig?.showSignature ?? true);
  const [headerSubTitle, setHeaderSubTitle] = useState(
    currentFlags.invoiceFormatConfig?.headerSubTitle || "TAX INVOICE (Original for Recipient)"
  );
  const [footerDeclaration, setFooterDeclaration] = useState(
    currentFlags.invoiceFormatConfig?.footerDeclaration ||
      "We declare that this invoice shows the actual price of the goods/services described and that all particulars are true and correct."
  );
  const [busy, setBusy] = useState(false);

  const visibleTemplates = useMemo(
    () =>
      INVOICE_TEMPLATE_CATALOG.filter(
        (t) => industryFilter === "All Industries" || t.industry === industryFilter
      ),
    [industryFilter]
  );

  const activeTemplate =
    INVOICE_TEMPLATE_CATALOG.find((t) => t.id === selectedTemplateId) ?? INVOICE_TEMPLATE_CATALOG[0];
  const accentCss = `rgb(${activeTemplate.accentRgb.join(",")})`;
  const softBgCss = `rgb(${activeTemplate.softBgRgb.join(",")})`;

  async function handleLogoUpload(file: File) {
    if (file.size > 1024 * 1024) {
      onError("Company logo image must be under 1 MB (PNG/JPG recommended).");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setLogoDataUrl(reader.result);
        onStatus("Header logo loaded into preview — click Save Default Design to apply ✓");
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleSignatureUpload(file: File) {
    if (file.size > 1024 * 1024) {
      onError("Signature image must be under 1 MB (PNG/JPG recommended).");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setSignatureDataUrl(reader.result);
        onStatus("Signature image loaded into preview — click Save Design to apply everywhere ✓");
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleSaveDesign() {
    if (!currentEntity) return;
    setBusy(true);
    onError(null);
    try {
      const nextConfig: InvoiceFormatConfig = {
        defaultTemplateId: selectedTemplateId,
        showHsnSummary,
        showBankDetails,
        showSignature,
        headerSubTitle: headerSubTitle.trim(),
        footerDeclaration: footerDeclaration.trim(),
        logoDataUrl,
        logoPosition,
      };
      const nextFlags = {
        ...currentFlags,
        logoDataUrl,
        signatureDataUrl,
        invoiceFormatConfig: nextConfig,
      };
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: currentEntity.id,
          featureFlags: nextFlags,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to save invoice design");
      await onReloadWorkspace();
      onStatus(`Saved "${activeTemplate.name}" & signature as default for ${currentEntity.company_code} ✓`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  function handleDownloadSamplePdf() {
    downloadBeautifulInvoicePdf({
      format: selectedTemplateId,
      docTitle: headerSubTitle || "TAX INVOICE",
      invoiceNumber: "INV-2026-001",
      invoiceDate: "2026-12-22",
      dueDate: "2027-01-21",
      sellerName: currentEntity?.name || "Your Enterprise Pvt Ltd",
      sellerCode: currentEntity?.company_code || "HQ",
      sellerAddress: currentEntity?.address || "Plot 42, Industrial Area Phase II, New Delhi 110020",
      sellerGstin: currentEntity?.gstin || "07AAACH7409R1Z3",
      isGstActive: currentEntity?.is_gst_registered ?? true,
      partyName: "Apex Infrastructure Traders",
      partyGstin: "07AAACB1234F1Z2",
      partyAddress: "Sector 18, Gurugram, Haryana 122015",
      placeOfSupply: "06-Haryana",
      isInterState: true,
      items: [
        {
          name: "Industrial Control Unit Model-X",
          hsnCode: "853710",
          qty: 2,
          unit: "NOS",
          rate: 25000,
          gstPct: 18,
          taxable: 50000,
          taxAmt: 9000,
          total: 59000,
        },
      ],
      additionalLedgers: [],
      subtotal: 50000,
      cgstTotal: 0,
      sgstTotal: 0,
      igstTotal: 9000,
      roundOff: 0,
      grandTotal: 59000,
      amountInWords: "Rupees Fifty Nine Thousand Only",
      bankDetails: showBankDetails ? "HDFC Bank • A/c 50200012345678 • IFSC HDFC0000042" : undefined,
      terms: footerDeclaration,
      signatureDataUrl: showSignature ? signatureDataUrl : undefined,
      logoDataUrl: logoDataUrl || undefined,
      logoPosition,
      showHsnSummary,
      showBankDetails,
      headerSubTitle,
      footerDeclaration,
    });
  }

  return (
    <div className="space-y-4">
      {/* Header Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Palette className="h-4 w-4 text-[#4c3cce]" />
            Invoice Design, Formatting &amp; Signature Studio (MyBillBook Style)
          </h2>
          <p className="text-xs text-slate-500">
            Choose from {INVOICE_TEMPLATE_CATALOG.length} Industry Templates, Upload Digital Signature, Toggle Fields &amp; Save Default Layout.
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
            onClick={handleDownloadSamplePdf}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce] hover:bg-indigo-100"
          >
            <Download className="h-3.5 w-3.5" /> Test Sample PDF
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleSaveDesign}
            className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3.5 py-1.5 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" /> {busy ? "Saving..." : "Save Default Design"}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left Controls: Templates + Signature + Formatting Options */}
        <div className="lg:col-span-5 space-y-4 text-xs">
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-900 flex items-center gap-1.5">
                <Layout className="h-3.5 w-3.5 text-[#4c3cce]" /> 1. Choose Theme &amp; Industry Format ({visibleTemplates.length})
              </span>
              <select
                value={industryFilter}
                onChange={(e) => setIndustryFilter(e.target.value)}
                className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 text-[11px] font-semibold"
              >
                {industries.map((ind) => (
                  <option key={ind} value={ind}>
                    {ind}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-y-auto pr-1">
              {visibleTemplates.map((tpl) => {
                const active = tpl.id === selectedTemplateId;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => setSelectedTemplateId(tpl.id)}
                    className={`rounded-xl border p-2.5 text-left transition flex items-start justify-between gap-2 ${
                      active
                        ? "border-[#4c3cce] bg-indigo-50/70 shadow-sm"
                        : "border-slate-200 hover:border-slate-300 bg-white"
                    }`}
                  >
                    <div>
                      <div className="font-bold text-slate-900 text-[11px]">{tpl.name}</div>
                      <div className="text-[10px] text-slate-500">
                        {tpl.badge} • {tpl.layoutStyle.replace("_", " ")}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <span
                        className="h-3.5 w-3.5 rounded-full border border-white shadow-sm"
                        style={{ backgroundColor: `rgb(${tpl.accentRgb.join(",")})` }}
                      />
                      {active && <Check className="h-3.5 w-3.5 text-[#4c3cce]" />}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
            <div className="font-bold text-slate-900 flex items-center gap-1.5">
              <ImagePlus className="h-3.5 w-3.5 text-[#4c3cce]" /> 2. Header Company Logo &amp; Digital Signature
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-700">Header Company Logo</span>
                <div className="flex items-center gap-1">
                  {(["LEFT", "CENTER", "RIGHT"] as const).map((pos) => (
                    <button
                      key={pos}
                      type="button"
                      onClick={() => setLogoPosition(pos)}
                      className={`rounded px-2 py-0.5 text-[10px] font-bold border ${
                        logoPosition === pos
                          ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                          : "bg-white text-slate-600 border-slate-300"
                      }`}
                    >
                      {pos}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-3">
                <label className="cursor-pointer rounded-lg border border-indigo-200 bg-white px-3 py-1.5 font-semibold text-[#4c3cce] hover:bg-indigo-50">
                  Import Logo Image
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleLogoUpload(f);
                    }}
                  />
                </label>
                {logoDataUrl && (
                  <>
                    <img
                      src={logoDataUrl}
                      alt="Company logo preview"
                      className="h-10 max-w-[110px] rounded border border-slate-200 bg-white object-contain p-0.5"
                    />
                    <button
                      type="button"
                      onClick={() => setLogoDataUrl("")}
                      className="text-rose-600 font-semibold hover:underline"
                    >
                      Remove
                    </button>
                  </>
                )}
              </div>
            </div>
            <div className="flex items-center gap-3 pt-1">
              <label className="cursor-pointer rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 font-semibold text-[#4c3cce] hover:bg-indigo-100">
                Upload Signature (PNG/JPG)
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleSignatureUpload(f);
                  }}
                />
              </label>
              {signatureDataUrl && (
                <>
                  <img
                    src={signatureDataUrl}
                    alt="Signature preview"
                    className="h-10 max-w-[120px] rounded border border-slate-200 bg-white object-contain p-0.5"
                  />
                  <button
                    type="button"
                    onClick={() => setSignatureDataUrl("")}
                    className="text-rose-600 font-semibold hover:underline"
                  >
                    Remove
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
            <div className="font-bold text-slate-900 flex items-center gap-1.5">
              <FileText className="h-3.5 w-3.5 text-[#4c3cce]" /> 3. Header, Sections &amp; Footer Formatting
            </div>
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Invoice Header Title</label>
              <input
                value={headerSubTitle}
                onChange={(e) => setHeaderSubTitle(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5"
              />
            </div>
            <div className="flex flex-wrap gap-4 pt-1">
              <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer">
                <input type="checkbox" checked={showHsnSummary} onChange={(e) => setShowHsnSummary(e.target.checked)} />
                Show HSN/SAC Table
              </label>
              <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer">
                <input type="checkbox" checked={showBankDetails} onChange={(e) => setShowBankDetails(e.target.checked)} />
                Show Bank Details &amp; UPI
              </label>
              <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer">
                <input type="checkbox" checked={showSignature} onChange={(e) => setShowSignature(e.target.checked)} />
                Show Signature Box
              </label>
            </div>
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Terms / Declaration Text</label>
              <textarea
                rows={2}
                value={footerDeclaration}
                onChange={(e) => setFooterDeclaration(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-[11px]"
              />
            </div>
          </div>
        </div>

        {/* Right Live A4 / POS Preview Canvas */}
        <div className="lg:col-span-7">
          <div className="bg-slate-200/70 border border-slate-300 rounded-2xl p-4 sm:p-6 flex justify-center">
            <div
              className={`bg-white shadow-xl border border-slate-200 w-full ${
                activeTemplate.layoutStyle === "thermal_pos" ? "max-w-xs" : "max-w-2xl"
              } overflow-hidden rounded-lg text-[11px]`}
            >
              {/* Banner Header */}
              <div
                className="p-4 flex justify-between items-start gap-3 text-white"
                style={{ backgroundColor: accentCss }}
              >
                <div className={`flex items-start gap-3 ${logoPosition === "CENTER" ? "flex-col" : ""}`}>
                  {logoDataUrl && logoPosition !== "RIGHT" && (
                    <img
                      src={logoDataUrl}
                      alt="Header Logo"
                      className="h-12 w-12 rounded bg-white/95 object-contain p-1 shadow-sm shrink-0"
                    />
                  )}
                  <div>
                    <div className="text-sm font-extrabold tracking-wide">
                      {currentEntity?.name || "YOUR BUSINESS NAME"}
                    </div>
                    <div className="opacity-90 text-[10px]">
                      {currentEntity?.address || "Plot 42, Industrial Estate, New Delhi 110020"}
                    </div>
                    <div className="font-mono text-[10px] mt-0.5">
                      GSTIN: {currentEntity?.gstin || "07AAACH7409R1Z3"}
                    </div>
                  </div>
                </div>
                <div className="flex items-start gap-3 text-right">
                  <div>
                    <div className="font-extrabold text-xs uppercase">{headerSubTitle}</div>
                    <div className="font-mono text-[10px] opacity-90 mt-0.5">No: INV-2026-001</div>
                    <div className="font-mono text-[10px] opacity-90">Date: 22-Dec-2026</div>
                  </div>
                  {logoDataUrl && logoPosition === "RIGHT" && (
                    <img
                      src={logoDataUrl}
                      alt="Header Logo"
                      className="h-12 w-12 rounded bg-white/95 object-contain p-1 shadow-sm shrink-0"
                    />
                  )}
                </div>
              </div>

              <div className="p-4 space-y-3">
                {/* Bill To */}
                <div className="grid grid-cols-2 gap-3 rounded-lg p-2.5" style={{ backgroundColor: softBgCss }}>
                  <div>
                    <div className="text-[9px] font-bold uppercase text-slate-500">Bill To</div>
                    <div className="font-bold text-slate-900">Apex Infrastructure Traders</div>
                    <div className="text-[10px] text-slate-600">GSTIN: 06AAACB1234F1Z2 • Haryana</div>
                  </div>
                  <div className="text-right">
                    <div className="text-[9px] font-bold uppercase text-slate-500">Template Style</div>
                    <div className="font-bold text-slate-800">{activeTemplate.name}</div>
                    <div className="text-[10px] text-slate-500">{activeTemplate.industry}</div>
                  </div>
                </div>

                {/* Items Preview Table */}
                <table className="w-full text-left border border-slate-200">
                  <thead style={{ backgroundColor: softBgCss }}>
                    <tr className="text-[10px] font-bold text-slate-700">
                      <th className="p-2"># Item Description</th>
                      <th className="p-2">HSN</th>
                      <th className="p-2 text-right">Qty</th>
                      <th className="p-2 text-right">Rate</th>
                      <th className="p-2 text-right">Taxable</th>
                      <th className="p-2 text-right">GST 18%</th>
                      <th className="p-2 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-t border-slate-100 font-mono">
                      <td className="p-2 font-sans font-semibold text-slate-900">1. Industrial Control Unit</td>
                      <td className="p-2">853710</td>
                      <td className="p-2 text-right">2 NOS</td>
                      <td className="p-2 text-right">25,000</td>
                      <td className="p-2 text-right">50,000</td>
                      <td className="p-2 text-right">9,000</td>
                      <td className="p-2 text-right font-bold">59,000</td>
                    </tr>
                  </tbody>
                </table>

                {showHsnSummary && (
                  <div className="rounded border border-slate-200 bg-slate-50 p-2 text-[10px] font-mono text-slate-600 flex justify-between">
                    <span>HSN 853710 Summary: Taxable ₹50,000.00</span>
                    <span>IGST @18%: ₹9,000.00</span>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-200 items-end">
                  <div className="space-y-1.5 text-[10px] text-slate-600">
                    {showBankDetails && (
                      <div className="rounded bg-slate-50 p-2 border border-slate-200">
                        <div className="font-bold text-slate-800">Bank Details</div>
                        <div>HDFC Bank • A/c: 50200012345678 • IFSC: HDFC0000042</div>
                      </div>
                    )}
                    <div className="italic">{footerDeclaration}</div>
                  </div>
                  <div className="text-right space-y-1">
                    <div className="text-sm font-extrabold font-mono" style={{ color: accentCss }}>
                      Grand Total: ₹59,000.00
                    </div>
                    {showSignature && (
                      <div className="pt-2 inline-flex flex-col items-end">
                        {signatureDataUrl ? (
                          <img src={signatureDataUrl} alt="Authorized Signature" className="h-10 object-contain" />
                        ) : (
                          <div className="h-8 w-28 border-b border-dashed border-slate-400" />
                        )}
                        <div className="text-[9px] font-bold text-slate-700 mt-0.5">
                          For {currentEntity?.name || "Authorized Signatory"}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
