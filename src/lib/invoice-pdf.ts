import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";

export type LayoutArchetype =
  | "banner"
  | "tally_boxed"
  | "sidebar_accent"
  | "minimal_clean"
  | "export_customs"
  | "thermal_pos";

export interface InvoiceTemplateSpec {
  id: string;
  name: string;
  industry: string;
  badge: string;
  layoutStyle: LayoutArchetype;
  accentRgb: [number, number, number];
  darkRgb: [number, number, number];
  softBgRgb: [number, number, number];
}

export const INVOICE_TEMPLATE_CATALOG: InvoiceTemplateSpec[] = [
  // 1. Core / General (4)
  { id: "modern", name: "Indigo Modern SaaS", industry: "General Business", badge: "Default", layoutStyle: "banner", accentRgb: [76, 60, 206], darkRgb: [30, 27, 75], softBgRgb: [238, 242, 255] },
  { id: "classic", name: "Royal GST Tally Box", industry: "General Business", badge: "Tally A4", layoutStyle: "tally_boxed", accentRgb: [30, 58, 138], darkRgb: [15, 23, 42], softBgRgb: [239, 246, 255] },
  { id: "minimal", name: "Clean Executive Minimal", industry: "General Business", badge: "Minimal", layoutStyle: "minimal_clean", accentRgb: [31, 41, 55], darkRgb: [17, 24, 39], softBgRgb: [248, 250, 252] },
  { id: "thermal", name: "80mm Thermal POS Receipt", industry: "General Business", badge: "POS 80mm", layoutStyle: "thermal_pos", accentRgb: [15, 23, 42], darkRgb: [15, 23, 42], softBgRgb: [241, 245, 249] },

  // 2. Retail & FMCG (5)
  { id: "retail_supermart", name: "Supermarket & Grocery GST", industry: "Retail & FMCG", badge: "FMCG", layoutStyle: "banner", accentRgb: [5, 150, 105], darkRgb: [6, 78, 59], softBgRgb: [236, 253, 245] },
  { id: "retail_fmcg", name: "FMCG Wholesale Distributor", industry: "Retail & FMCG", badge: "Wholesale", layoutStyle: "tally_boxed", accentRgb: [217, 119, 6], darkRgb: [120, 53, 15], softBgRgb: [255, 251, 235] },
  { id: "retail_electronics", name: "Electronics & Serial Warranty", industry: "Retail & FMCG", badge: "Warranty", layoutStyle: "sidebar_accent", accentRgb: [37, 99, 235], darkRgb: [30, 58, 138], softBgRgb: [239, 246, 255] },
  { id: "retail_cash_memo", name: "Counter Retail Cash Memo", industry: "Retail & FMCG", badge: "Cash Memo", layoutStyle: "minimal_clean", accentRgb: [220, 38, 38], darkRgb: [127, 29, 29], softBgRgb: [254, 242, 242] },
  { id: "retail_d2c", name: "D2C E-Commerce Dispatch", industry: "Retail & FMCG", badge: "D2C", layoutStyle: "banner", accentRgb: [124, 58, 237], darkRgb: [76, 29, 149], softBgRgb: [245, 243, 255] },

  // 3. Manufacturing & Industrial (5)
  { id: "mfg_precision", name: "Precision Engineering & CNC", industry: "Manufacturing & Industrial", badge: "Engineering", layoutStyle: "tally_boxed", accentRgb: [15, 118, 110], darkRgb: [19, 78, 74], softBgRgb: [240, 253, 250] },
  { id: "mfg_steel", name: "Steel, Metal & Fabrication", industry: "Manufacturing & Industrial", badge: "Metal", layoutStyle: "sidebar_accent", accentRgb: [51, 65, 85], darkRgb: [15, 23, 42], softBgRgb: [241, 245, 249] },
  { id: "mfg_packaging", name: "Packaging, Cartons & Polybag", industry: "Manufacturing & Industrial", badge: "Packaging", layoutStyle: "banner", accentRgb: [180, 83, 9], darkRgb: [120, 53, 15], softBgRgb: [255, 247, 237] },
  { id: "mfg_machinery", name: "Industrial Machinery & Plant", industry: "Manufacturing & Industrial", badge: "Machinery", layoutStyle: "tally_boxed", accentRgb: [29, 78, 216], darkRgb: [30, 58, 138], softBgRgb: [239, 246, 255] },
  { id: "mfg_polymers", name: "Plastics, Moulding & Polymers", industry: "Manufacturing & Industrial", badge: "Polymers", layoutStyle: "minimal_clean", accentRgb: [14, 116, 144], darkRgb: [22, 78, 99], softBgRgb: [236, 254, 255] },

  // 4. Import / Export & Customs (4)
  { id: "exp_commercial", name: "Export Commercial Invoice (LUT)", industry: "Import / Export & Customs", badge: "Commercial", layoutStyle: "export_customs", accentRgb: [67, 56, 202], darkRgb: [49, 46, 129], softBgRgb: [238, 242, 255] },
  { id: "exp_customs", name: "Customs Duty & Landed Cost", industry: "Import / Export & Customs", badge: "Customs", layoutStyle: "export_customs", accentRgb: [17, 24, 39], darkRgb: [15, 23, 42], softBgRgb: [243, 244, 246] },
  { id: "exp_sez", name: "SEZ Zero-Rated Supply A4", industry: "Import / Export & Customs", badge: "SEZ", layoutStyle: "tally_boxed", accentRgb: [4, 120, 87], darkRgb: [6, 78, 59], softBgRgb: [236, 253, 245] },
  { id: "exp_packing", name: "International Freight & Packing", industry: "Import / Export & Customs", badge: "Packing", layoutStyle: "sidebar_accent", accentRgb: [3, 105, 161], darkRgb: [12, 74, 110], softBgRgb: [240, 249, 255] },

  // 5. IT, SaaS & Consulting (4)
  { id: "it_saas", name: "Cloud SaaS & Subscription", industry: "IT, SaaS & Consulting", badge: "SaaS", layoutStyle: "banner", accentRgb: [79, 70, 229], darkRgb: [49, 46, 129], softBgRgb: [238, 242, 255] },
  { id: "it_agency", name: "Digital Creative & Media Agency", industry: "IT, SaaS & Consulting", badge: "Agency", layoutStyle: "sidebar_accent", accentRgb: [147, 51, 234], darkRgb: [88, 28, 135], softBgRgb: [250, 245, 255] },
  { id: "it_consulting", name: "CA / Legal / Advisory Fee Note", industry: "IT, SaaS & Consulting", badge: "Advisory", layoutStyle: "minimal_clean", accentRgb: [30, 41, 59], darkRgb: [15, 23, 42], softBgRgb: [248, 250, 252] },
  { id: "it_hardware_amc", name: "IT Hardware & AMC Support", industry: "IT, SaaS & Consulting", badge: "AMC", layoutStyle: "tally_boxed", accentRgb: [2, 132, 199], darkRgb: [12, 74, 110], softBgRgb: [240, 249, 255] },

  // 6. Pharma, Medical & Chemicals (4)
  { id: "pharma_chem", name: "Pharma Wholesale (Batch / Exp)", industry: "Pharma, Medical & Chemicals", badge: "Pharma", layoutStyle: "tally_boxed", accentRgb: [13, 148, 136], darkRgb: [19, 78, 74], softBgRgb: [240, 253, 250] },
  { id: "pharma_clinic", name: "Surgical, Medical & Clinic", industry: "Pharma, Medical & Chemicals", badge: "Medical", layoutStyle: "banner", accentRgb: [22, 163, 74], darkRgb: [20, 83, 45], softBgRgb: [240, 253, 244] },
  { id: "chem_industrial", name: "Industrial Chemicals & Solvents", industry: "Pharma, Medical & Chemicals", badge: "Chemical", layoutStyle: "sidebar_accent", accentRgb: [202, 138, 4], darkRgb: [113, 63, 18], softBgRgb: [254, 252, 232] },
  { id: "pharma_lab", name: "Diagnostics & Lab Supply", industry: "Pharma, Medical & Chemicals", badge: "Lab", layoutStyle: "minimal_clean", accentRgb: [8, 145, 178], darkRgb: [22, 78, 99], softBgRgb: [236, 254, 255] },

  // 7. Textiles, Apparel & Footwear (4)
  { id: "tex_boutique", name: "Fashion & Boutique Studio", industry: "Textiles, Apparel & Footwear", badge: "Boutique", layoutStyle: "sidebar_accent", accentRgb: [190, 24, 93], darkRgb: [131, 24, 67], softBgRgb: [253, 242, 248] },
  { id: "tex_wholesale", name: "Surat / Ludhiana Wholesale Textile", industry: "Textiles, Apparel & Footwear", badge: "Textile", layoutStyle: "tally_boxed", accentRgb: [126, 34, 206], darkRgb: [88, 28, 135], softBgRgb: [250, 245, 255] },
  { id: "tex_garments", name: "Apparel, Knitwear & Hosiery", industry: "Textiles, Apparel & Footwear", badge: "Apparel", layoutStyle: "banner", accentRgb: [225, 29, 72], darkRgb: [136, 19, 55], softBgRgb: [255, 241, 242] },
  { id: "tex_footwear", name: "Footwear & Leather Goods GST", industry: "Textiles, Apparel & Footwear", badge: "Footwear", layoutStyle: "minimal_clean", accentRgb: [120, 53, 15], darkRgb: [69, 26, 3], softBgRgb: [255, 251, 235] },

  // 8. Construction, Hardware & Electrical (4)
  { id: "const_tiles", name: "Tiles, Sanitaryware & Marble", industry: "Construction, Hardware & Electrical", badge: "Tiles", layoutStyle: "tally_boxed", accentRgb: [87, 83, 78], darkRgb: [41, 37, 36], softBgRgb: [245, 245, 244] },
  { id: "const_electrical", name: "Cables, Switchgear & LED", industry: "Construction, Hardware & Electrical", badge: "Electrical", layoutStyle: "banner", accentRgb: [234, 88, 12], darkRgb: [124, 45, 18], softBgRgb: [255, 247, 237] },
  { id: "const_cement", name: "Cement, TMT Steel & Aggregates", industry: "Construction, Hardware & Electrical", badge: "Infra", layoutStyle: "sidebar_accent", accentRgb: [71, 85, 105], darkRgb: [30, 41, 59], softBgRgb: [248, 250, 252] },
  { id: "const_boq", name: "Contractor & Turnkey BOQ Bill", industry: "Construction, Hardware & Electrical", badge: "BOQ", layoutStyle: "minimal_clean", accentRgb: [185, 28, 28], darkRgb: [127, 29, 29], softBgRgb: [254, 242, 242] },

  // 9. Automotive & Spare Parts (4)
  { id: "auto_spares", name: "Auto Spare Parts & Lubricants", industry: "Automotive & Spare Parts", badge: "Spares", layoutStyle: "banner", accentRgb: [153, 27, 27], darkRgb: [69, 10, 10], softBgRgb: [254, 242, 242] },
  { id: "auto_workshop", name: "Garage, Detailing & Job Card", industry: "Automotive & Spare Parts", badge: "Service", layoutStyle: "tally_boxed", accentRgb: [31, 41, 55], darkRgb: [17, 24, 39], softBgRgb: [243, 244, 246] },
  { id: "auto_tyre", name: "Tyre, Battery & Accessories", industry: "Automotive & Spare Parts", badge: "Tyre", layoutStyle: "sidebar_accent", accentRgb: [21, 128, 61], darkRgb: [20, 83, 45], softBgRgb: [240, 253, 244] },
  { id: "auto_ev", name: "EV Components & Charging", industry: "Automotive & Spare Parts", badge: "EV Tech", layoutStyle: "minimal_clean", accentRgb: [5, 150, 105], darkRgb: [6, 78, 59], softBgRgb: [236, 253, 245] },

  // 10. Logistics, Hospitality, Gems & Specialized (7)
  { id: "log_freight", name: "Transport, LR & Freight Memo", industry: "Logistics, Hospitality & Specialty", badge: "Logistics", layoutStyle: "tally_boxed", accentRgb: [2, 132, 199], darkRgb: [12, 74, 110], softBgRgb: [240, 249, 255] },
  { id: "log_warehouse", name: "3PL Cold Storage & Warehouse", industry: "Logistics, Hospitality & Specialty", badge: "3PL", layoutStyle: "banner", accentRgb: [30, 64, 175], darkRgb: [30, 58, 138], softBgRgb: [239, 246, 255] },
  { id: "log_courier", name: "Courier, Cargo & Airway Bill", industry: "Logistics, Hospitality & Specialty", badge: "Cargo", layoutStyle: "sidebar_accent", accentRgb: [194, 65, 12], darkRgb: [124, 45, 18], softBgRgb: [255, 247, 237] },
  { id: "hosp_hotel", name: "Hotel, Banquet & Catering GST", industry: "Logistics, Hospitality & Specialty", badge: "Hotel", layoutStyle: "minimal_clean", accentRgb: [180, 83, 9], darkRgb: [120, 53, 15], softBgRgb: [255, 251, 235] },
  { id: "hosp_jewels", name: "Jewellery & Hallmarked Bullion", industry: "Logistics, Hospitality & Specialty", badge: "Jewels", layoutStyle: "sidebar_accent", accentRgb: [161, 98, 7], darkRgb: [113, 63, 18], softBgRgb: [254, 252, 232] },
  { id: "hosp_solar", name: "Solar EPC & Renewable Energy", industry: "Logistics, Hospitality & Specialty", badge: "Solar", layoutStyle: "banner", accentRgb: [21, 128, 61], darkRgb: [20, 83, 45], softBgRgb: [240, 253, 244] },
  { id: "hosp_agri", name: "Agri, Seeds, Fertilizer & Mandi", industry: "Logistics, Hospitality & Specialty", badge: "Agri", layoutStyle: "tally_boxed", accentRgb: [63, 98, 18], darkRgb: [54, 83, 20], softBgRgb: [247, 254, 231] },
];

export type InvoiceFormatId = string;

export function getInvoiceTemplate(formatId: string): InvoiceTemplateSpec {
  return INVOICE_TEMPLATE_CATALOG.find((t) => t.id === formatId) ?? INVOICE_TEMPLATE_CATALOG[0];
}

export interface PdfInvoiceData {
  format: InvoiceFormatId;
  docTitle: string;
  invoiceNumber: string;
  invoiceDate: string;
  effectiveDate?: string;
  partyBillNo?: string;
  partyBillDate?: string;
  dueDate: string;
  currencyCode?: string;
  currencyPrefix?: string;
  sellerName: string;
  sellerCode: string;
  sellerAddress?: string;
  sellerGstin?: string | null;
  isGstActive: boolean;
  partyName: string;
  partyRegType?: string;
  partyGstin?: string;
  partyPhone?: string;
  partyEmail?: string;
  partyAddress?: string;
  partyState?: string;
  partyPincode?: string;
  shipToName?: string;
  shipToAddress?: string;
  shipToGstin?: string;
  shipToState?: string;
  shipToPincode?: string;
  shipToPhone?: string;
  dispatchFromName?: string;
  dispatchFromAddress?: string;
  dispatchFromGstin?: string;
  dispatchFromState?: string;
  dispatchFromPincode?: string;
  dispatchFromPhone?: string;
  billCustomFields?: Array<{ label: string; value: string }>;
  dispatchCustomFields?: Array<{ label: string; value: string }>;
  shipToCustomFields?: Array<{ label: string; value: string }>;
  placeOfSupply: string;
  isInterState: boolean;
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
  additionalLedgers: Array<{
    name: string;
    kind: "CHARGE" | "DISCOUNT";
    amount: number;
    gstPct: number;
    taxAmt: number;
  }>;
  subtotal: number;
  cgstTotal: number;
  sgstTotal: number;
  igstTotal: number;
  roundOff: number;
  grandTotal: number;
  amountInWords: string;
  notes?: string;
  vehicleNo?: string;
  lrNo?: string;
  fromPincode?: string;
  toPincode?: string;
  distanceKm?: number | null;
  ewayBillNo?: string;
  bankDetails?: string;
  terms?: string;
  logoDataUrl?: string;
  logoPosition?: "LEFT" | "CENTER" | "RIGHT";
  signatureDataUrl?: string;
  showHsnSummary?: boolean;
  showBankDetails?: boolean;
  headerSubTitle?: string;
  footerDeclaration?: string;
  customTemplateSpec?: InvoiceTemplateSpec;
}

export function hexToRgbTuple(hex: string, fallback: [number, number, number] = [76, 60, 206]): [number, number, number] {
  const clean = (hex || "").replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

// jsPDF default Helvetica lacks the Unicode ₹ glyph; map safely to clean ASCII prefix
function pdfCurPrefix(data: PdfInvoiceData): string {
  const code = (data.currencyCode || "INR").trim().toUpperCase();
  if (code === "INR") return "Rs.";
  if (code === "USD") return "$";
  if (code === "EUR") return "EUR ";
  if (code === "GBP") return "GBP ";
  return `${code} `;
}

export function downloadBeautifulInvoicePdf(data: PdfInvoiceData) {
  const tpl = data.customTemplateSpec ?? getInvoiceTemplate(data.format);
  if (tpl.layoutStyle === "thermal_pos") {
    generateThermalReceiptPdf(data);
    return;
  }

  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const accent = tpl.accentRgb;
  const dark = tpl.darkRgb;
  const soft = tpl.softBgRgb;
  const cur = pdfCurPrefix(data);
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 13;
  const contentWidth = pageWidth - margin * 2;
  const fmt = (n: number) =>
    n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // Outer document frame for formal Tally Boxed / Export templates
  if (tpl.layoutStyle === "tally_boxed" || tpl.layoutStyle === "export_customs") {
    doc.setDrawColor(accent[0], accent[1], accent[2]);
    doc.setLineWidth(0.45);
    doc.rect(margin - 2, 8, contentWidth + 4, 281);
    doc.setLineWidth(0.2);
  }

  let cursorY = 12;

  // Header Block by Archetype
  const hasLogo = Boolean(data.logoDataUrl && data.logoDataUrl.startsWith("data:image/"));
  const logoPos = data.logoPosition ?? "LEFT";
  const drawHeaderLogo = (x: number, y: number, w = 16, h = 16) => {
    if (!hasLogo || !data.logoDataUrl) return;
    try {
      const imgType = data.logoDataUrl.includes("image/png") ? "PNG" : "JPEG";
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(x - 0.5, y - 0.5, w + 1, h + 1, 1, 1, "F");
      doc.addImage(data.logoDataUrl, imgType, x, y, w, h);
    } catch {
      // ignore malformed image data
    }
  };
  const leftLogoOffset = hasLogo && logoPos === "LEFT" ? 19 : 0;
  const rightLogoOffset = hasLogo && logoPos === "RIGHT" ? 19 : 0;
  const centerLogoX = pageWidth / 2 - 8;

  if (tpl.layoutStyle === "banner") {
    doc.setFillColor(accent[0], accent[1], accent[2]);
    doc.rect(0, 0, pageWidth, 34, "F");

    if (hasLogo && logoPos === "LEFT") drawHeaderLogo(margin, 8);
    if (hasLogo && logoPos === "CENTER") drawHeaderLogo(centerLogoX, 4, 15, 15);
    if (hasLogo && logoPos === "RIGHT") drawHeaderLogo(pageWidth - margin - 16, 8);

    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(15);
    doc.text((data.sellerName || "Business Enterprise").slice(0, 42), margin + leftLogoOffset, 12);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    const sellerAddrLines = doc.splitTextToSize(
      [
        data.isGstActive
          ? `GSTIN: ${data.sellerGstin || "Active"}  |  Code: ${data.sellerCode}`
          : `Non-GST Regular Business  |  Code: ${data.sellerCode}`,
        data.sellerAddress || "",
      ]
        .filter(Boolean)
        .join("\n"),
      105 - leftLogoOffset
    );
    doc.text(sellerAddrLines.slice(0, 3), margin + leftLogoOffset, 18);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.text(data.docTitle.toUpperCase(), pageWidth - margin - rightLogoOffset, 12, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.text(`Invoice No: ${data.invoiceNumber}`, pageWidth - margin - rightLogoOffset, 18.5, { align: "right" });
    doc.text(`Date: ${data.invoiceDate}   |   Due: ${data.dueDate}`, pageWidth - margin - rightLogoOffset, 24, {
      align: "right",
    });
    if (data.partyBillNo) {
      doc.text(
        `Party Bill: ${data.partyBillNo}${data.partyBillDate ? ` (${data.partyBillDate})` : ""}`,
        pageWidth - margin - rightLogoOffset,
        29.5,
        { align: "right" }
      );
    }
    cursorY = 39;
  } else if (tpl.layoutStyle === "sidebar_accent") {
    doc.setFillColor(accent[0], accent[1], accent[2]);
    doc.rect(0, 0, 5.5, 297, "F");
    doc.setFillColor(soft[0], soft[1], soft[2]);
    doc.rect(5.5, 0, pageWidth - 5.5, 34, "F");

    if (hasLogo && logoPos === "LEFT") drawHeaderLogo(margin, 8);
    if (hasLogo && logoPos === "CENTER") drawHeaderLogo(centerLogoX, 4, 15, 15);
    if (hasLogo && logoPos === "RIGHT") drawHeaderLogo(pageWidth - margin - 16, 8);

    doc.setTextColor(dark[0], dark[1], dark[2]);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(15);
    doc.text((data.sellerName || "Business Enterprise").slice(0, 42), margin + leftLogoOffset, 12.5);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text(
      doc.splitTextToSize(
        [
          data.isGstActive ? `GSTIN: ${data.sellerGstin || "Active"} | ${data.sellerCode}` : `Code: ${data.sellerCode}`,
          data.sellerAddress || "",
        ]
          .filter(Boolean)
          .join(" • "),
        106 - leftLogoOffset
      ),
      margin + leftLogoOffset,
      18
    );

    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.setTextColor(accent[0], accent[1], accent[2]);
    doc.text(data.docTitle.toUpperCase(), pageWidth - margin - rightLogoOffset, 12.5, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    doc.text(`No: ${data.invoiceNumber}`, pageWidth - margin - rightLogoOffset, 18.5, { align: "right" });
    doc.text(`Date: ${data.invoiceDate} | Due: ${data.dueDate}`, pageWidth - margin - rightLogoOffset, 24, { align: "right" });
    cursorY = 39;
  } else {
    // Tally Boxed / Export Customs / Clean Minimal
    doc.setFillColor(soft[0], soft[1], soft[2]);
    doc.rect(margin - 2, 8, contentWidth + 4, 27, "F");
    doc.setDrawColor(accent[0], accent[1], accent[2]);
    doc.line(margin - 2, 35, pageWidth - margin + 2, 35);

    if (hasLogo && logoPos === "LEFT") drawHeaderLogo(margin + 1, 11);
    if (hasLogo && logoPos === "CENTER") drawHeaderLogo(centerLogoX, 10, 15, 15);
    if (hasLogo && logoPos === "RIGHT") drawHeaderLogo(pageWidth - margin - 17, 11);

    doc.setTextColor(dark[0], dark[1], dark[2]);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14);
    doc.text((data.sellerName || "Business Enterprise").slice(0, 44), margin + 1 + leftLogoOffset, 16);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    doc.text(
      doc.splitTextToSize(
        [
          data.isGstActive ? `GSTIN: ${data.sellerGstin || "Active"} | ${data.sellerCode}` : `Non-GST | ${data.sellerCode}`,
          data.sellerAddress || "",
        ]
          .filter(Boolean)
          .join("\n"),
        104 - leftLogoOffset
      ).slice(0, 3),
      margin + 1 + leftLogoOffset,
      21
    );

    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.setTextColor(accent[0], accent[1], accent[2]);
    doc.text(`${data.docTitle.toUpperCase()}`, pageWidth - margin - 1 - rightLogoOffset, 15.5, { align: "right" });
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`Voucher No: ${data.invoiceNumber}`, pageWidth - margin - 1 - rightLogoOffset, 21.5, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.text(
      `Date: ${data.invoiceDate}${data.effectiveDate && data.effectiveDate !== data.invoiceDate ? ` (Eff: ${data.effectiveDate})` : ""}`,
      pageWidth - margin - 1 - rightLogoOffset,
      26.5,
      { align: "right" }
    );
    if (data.partyBillNo) {
      doc.text(
        `Supplier Bill: ${data.partyBillNo}${data.partyBillDate ? ` Dt ${data.partyBillDate}` : ""}`,
        pageWidth - margin - 1 - rightLogoOffset,
        31.5,
        { align: "right" }
      );
    } else {
      doc.text(`Template: ${tpl.industry} — ${tpl.badge}`, pageWidth - margin - 1 - rightLogoOffset, 31.5, { align: "right" });
    }
    cursorY = 39;
  }

  // Party & Dispatch Info Cards (Bill To/From, Ship To, Dispatch From + Custom Fields)
  const cardWidth = (contentWidth - 4) / 2;
  const rightCardX = margin + cardWidth + 4;
  const billMetaRaw = [
    data.isGstActive
      ? `${data.partyRegType ? `${data.partyRegType} | ` : ""}GSTIN: ${data.partyGstin || "Unregistered"}`
      : data.partyRegType || "Regular Party Account",
    data.partyAddress || "",
    [
      data.partyState ? `State: ${data.partyState}` : "",
      data.partyPincode ? `PIN: ${data.partyPincode}` : "",
    ]
      .filter(Boolean)
      .join(" | "),
    [
      data.partyPhone ? `Ph/Mob: ${data.partyPhone}` : "",
      data.partyEmail ? `Email: ${data.partyEmail}` : "",
    ]
      .filter(Boolean)
      .join(" | "),
    ...(data.billCustomFields || [])
      .filter((f) => f.label.trim() && f.value.trim())
      .map((f) => `${f.label.trim()}: ${f.value.trim()}`),
  ].filter(Boolean);
  const billMetaLines = doc.splitTextToSize(billMetaRaw.join("\n"), cardWidth - 7);

  const shipMetaRaw = [
    `Place of Supply: ${data.placeOfSupply}`,
    data.shipToGstin ? `Ship GSTIN: ${data.shipToGstin}` : "",
    data.shipToAddress || data.partyAddress || "Same as Registered Address",
    [
      data.shipToState ? `State: ${data.shipToState}` : "",
      data.shipToPincode ? `PIN: ${data.shipToPincode}` : "",
      data.shipToPhone ? `Ph: ${data.shipToPhone}` : "",
    ]
      .filter(Boolean)
      .join(" | "),
    ...(data.shipToCustomFields || [])
      .filter((f) => f.label.trim() && f.value.trim())
      .map((f) => `${f.label.trim()}: ${f.value.trim()}`),
    data.dispatchFromAddress || data.dispatchFromName
      ? `--- DISPATCH FROM ---\n${data.dispatchFromName || "Origin"}${data.dispatchFromGstin ? ` (GSTIN: ${data.dispatchFromGstin})` : ""}\n${[
          data.dispatchFromAddress || "",
          [
            data.dispatchFromState ? `State: ${data.dispatchFromState}` : "",
            data.dispatchFromPincode ? `PIN: ${data.dispatchFromPincode}` : "",
            data.dispatchFromPhone ? `Ph: ${data.dispatchFromPhone}` : "",
          ]
            .filter(Boolean)
            .join(" | "),
        ]
          .filter(Boolean)
          .join("\n")}`
      : "",
    ...(data.dispatchCustomFields || [])
      .filter((f) => f.label.trim() && f.value.trim())
      .map((f) => `${f.label.trim()}: ${f.value.trim()}`),
    [
      data.fromPincode && data.toPincode
        ? `Route PIN: ${data.fromPincode}->${data.toPincode}${data.distanceKm ? ` (${data.distanceKm} km)` : ""}`
        : "",
      data.vehicleNo ? `Veh: ${data.vehicleNo}` : "",
      data.ewayBillNo ? `EWB: ${data.ewayBillNo}` : "",
    ]
      .filter(Boolean)
      .join(" | "),
  ].filter(Boolean);
  const shipMetaLines = doc.splitTextToSize(shipMetaRaw.join("\n"), cardWidth - 7);

  const maxCardLines = Math.max(billMetaLines.length, shipMetaLines.length, 3);
  const cardHeight = Math.max(34, 17 + maxCardLines * 3.6);
  doc.setDrawColor(203, 213, 225);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(margin, cursorY, cardWidth, cardHeight, 1.5, 1.5, "FD");
  doc.roundedRect(rightCardX, cursorY, cardWidth, cardHeight, 1.5, 1.5, "FD");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.5);
  doc.setTextColor(accent[0], accent[1], accent[2]);
  doc.text("BILL TO / BILL FROM (REGISTERED)", margin + 3.5, cursorY + 5);
  doc.text("SHIP TO & DISPATCH FROM", rightCardX + 3.5, cursorY + 5);

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(9.5);
  doc.text((data.partyName || "Cash / Walk-in Party").slice(0, 42), margin + 3.5, cursorY + 10.5);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.8);
  doc.text(billMetaLines, margin + 3.5, cursorY + 15);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.text((data.shipToName || data.partyName || "Same as Buyer").slice(0, 40), rightCardX + 3.5, cursorY + 10.5);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.8);
  doc.text(shipMetaLines, rightCardX + 3.5, cursorY + 15);

  cursorY += cardHeight + 4;

  // Main Itemized Table
  const tableRows = data.items.map((it, idx) => [
    String(idx + 1),
    it.name + (it.hsnCode && data.isGstActive ? `\nHSN/SAC: ${it.hsnCode}` : ""),
    `${it.qty} ${it.unit}`,
    `${cur}${fmt(it.rate)}`,
    `${cur}${fmt(it.taxable)}`,
    data.isGstActive ? `${it.gstPct}%\n(${cur}${fmt(it.taxAmt)})` : "0%",
    `${cur}${fmt(it.total)}`,
  ]);

  for (const add of data.additionalLedgers) {
    const sign = add.kind === "DISCOUNT" ? "-" : "+";
    tableRows.push([
      "-",
      `${add.name} (${add.kind === "DISCOUNT" ? "Discount" : "Additional Charge"})`,
      "1",
      `${sign}${cur}${fmt(add.amount)}`,
      `${sign}${cur}${fmt(add.amount)}`,
      data.isGstActive && add.gstPct > 0 ? `${add.gstPct}%\n(${cur}${fmt(add.taxAmt)})` : "-",
      `${sign}${cur}${fmt(add.amount + add.taxAmt)}`,
    ]);
  }

  autoTable(doc, {
    startY: cursorY,
    head: [["#", "Description of Goods / Services", "Qty", "Rate", "Taxable", "GST", "Total"]],
    body: tableRows,
    theme: "grid",
    headStyles: {
      fillColor: accent,
      textColor: [255, 255, 255],
      fontStyle: "bold",
      fontSize: 8,
      cellPadding: 2.5,
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    bodyStyles: {
      fontSize: 8,
      textColor: [30, 41, 59],
      cellPadding: 2.4,
      valign: "top",
    },
    columnStyles: {
      0: { halign: "center", cellWidth: 9 },
      1: { halign: "left", cellWidth: 66 },
      2: { halign: "right", cellWidth: 20 },
      3: { halign: "right", cellWidth: 22 },
      4: { halign: "right", cellWidth: 23 },
      5: { halign: "right", cellWidth: 20 },
      6: { halign: "right", cellWidth: 24, fontStyle: "bold" },
    },
    margin: { left: margin, right: margin },
  });

  let nextY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120) + 5;

  // HSN-Wise Tax Summary Table when GST is active
  if (data.isGstActive && data.items.length > 0 && data.showHsnSummary !== false) {
    const hsnMap = new Map<string, { hsn: string; taxable: number; tax: number; rate: number }>();
    for (const it of data.items) {
      const key = `${it.hsnCode || "NA"}_${it.gstPct}`;
      const existing = hsnMap.get(key) ?? { hsn: it.hsnCode || "NA", taxable: 0, tax: 0, rate: it.gstPct };
      existing.taxable += it.taxable;
      existing.tax += it.taxAmt;
      hsnMap.set(key, existing);
    }
    const hsnRows = Array.from(hsnMap.values()).map((h) => [
      h.hsn,
      `${cur}${fmt(h.taxable)}`,
      data.isInterState ? `${h.rate}%` : `${h.rate / 2}% + ${h.rate / 2}%`,
      `${cur}${fmt(h.tax)}`,
      `${cur}${fmt(h.taxable + h.tax)}`,
    ]);
    autoTable(doc, {
      startY: nextY,
      head: [["HSN / SAC", "Taxable Value", data.isInterState ? "IGST %" : "CGST + SGST %", "Total Tax", "HSN Total"]],
      body: hsnRows,
      theme: "plain",
      headStyles: {
        fillColor: soft,
        textColor: dark,
        fontStyle: "bold",
        fontSize: 7.5,
        cellPadding: 1.8,
      },
      bodyStyles: {
        fontSize: 7.5,
        textColor: [51, 65, 85],
        cellPadding: 1.6,
      },
      columnStyles: {
        0: { halign: "left" },
        1: { halign: "right" },
        2: { halign: "center" },
        3: { halign: "right" },
        4: { halign: "right", fontStyle: "bold" },
      },
      margin: { left: margin, right: margin },
    });
    nextY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? nextY) + 5;
  }

  // Page overflow guard so Summary & Signatory box never clip
  if (nextY > 232) {
    doc.addPage();
    nextY = 18;
  }

  // Bottom 2 Columns: Amount in Words + Terms (Left) | Summary Totals (Right)
  const leftW = 104;
  const rightW = contentWidth - leftW - 4;
  const rightX = margin + leftW + 4;
  const boxH = 44;

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, nextY, leftW, boxH, 1.5, 1.5, "FD");
  doc.roundedRect(rightX, nextY, rightW, boxH, 1.5, 1.5, "FD");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.5);
  doc.setTextColor(accent[0], accent[1], accent[2]);
  doc.text("AMOUNT CHARGEABLE (IN WORDS)", margin + 3.5, nextY + 5.5);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(doc.splitTextToSize(data.amountInWords, leftW - 7).slice(0, 2), margin + 3.5, nextY + 10.5);

  if (data.notes || data.bankDetails) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(51, 65, 85);
    const metaNote = [data.notes ? `Note: ${data.notes}` : "", data.bankDetails || ""]
      .filter(Boolean)
      .join(" | ");
    doc.text(doc.splitTextToSize(metaNote, leftW - 7).slice(0, 2), margin + 3.5, nextY + 21);
  }

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7);
  doc.setTextColor(100, 116, 139);
  doc.text(
    doc.splitTextToSize(
      `Terms: ${data.terms || "1. Goods once sold will not be taken back. 2. Subject to local jurisdiction."}`,
      leftW - 7
    ).slice(0, 2),
    margin + 3.5,
    nextY + 34
  );

  // Right Totals Card
  let ry = nextY + 7;
  const drawTotalRow = (label: string, val: string, bold = false) => {
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(bold ? 10 : 8.5);
    doc.setTextColor(bold ? accent[0] : 51, bold ? accent[1] : 65, bold ? accent[2] : 85);
    doc.text(label, rightX + 4, ry);
    doc.text(val, pageWidth - margin - 4, ry, { align: "right" });
    ry += bold ? 6.5 : 5.2;
  };

  drawTotalRow("Taxable Value", `${cur}${fmt(data.subtotal)}`);
  if (data.isGstActive) {
    if (data.isInterState) {
      drawTotalRow("IGST", `${cur}${fmt(data.igstTotal)}`);
    } else {
      drawTotalRow("CGST", `${cur}${fmt(data.cgstTotal)}`);
      drawTotalRow("SGST", `${cur}${fmt(data.sgstTotal)}`);
    }
  }
  if (Math.abs(data.roundOff) > 0.001) {
    drawTotalRow("Round Off", `${cur}${data.roundOff.toFixed(2)}`);
  }
  doc.setDrawColor(203, 213, 225);
  doc.line(rightX + 4, ry - 1.5, pageWidth - margin - 4, ry - 1.5);
  ry += 3.5;
  drawTotalRow("GRAND TOTAL", `${cur}${fmt(data.grandTotal)}`, true);

  // Signatory Footer
  const sigY = Math.min(nextY + boxH + 8, 276);
  doc.setDrawColor(226, 232, 240);
  doc.line(margin, sigY - 3, pageWidth - margin, sigY - 3);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text(`Layout: ${tpl.industry} • ${tpl.name} | EasyAccount Cloud ERP`, margin, sigY + 6);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`For ${data.sellerName}`, pageWidth - margin, sigY + 1, { align: "right" });
  if (data.signatureDataUrl && data.signatureDataUrl.startsWith("data:image/")) {
    try {
      const imgType = data.signatureDataUrl.includes("image/png") ? "PNG" : "JPEG";
      doc.addImage(data.signatureDataUrl, imgType, pageWidth - margin - 34, sigY + 2, 32, 11);
    } catch {
      // ignore invalid image signature data
    }
  }
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.text("Authorized Signatory", pageWidth - margin, sigY + 16, { align: "right" });
  if (data.footerDeclaration) {
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text(data.footerDeclaration.slice(0, 120), margin, sigY + 12);
  }

  const safeNum = (data.invoiceNumber || "INVOICE").replace(/[^a-zA-Z0-9_-]/g, "_");
  doc.save(`${safeNum}.pdf`);
}

function generateThermalReceiptPdf(data: PdfInvoiceData) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: [80, 220] });
  const fmt = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cur = pdfCurPrefix(data);
  let y = 10;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(data.sellerName, 40, y, { align: "center", maxWidth: 72 });
  y += 5;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  if (data.sellerAddress) {
    doc.text(data.sellerAddress.slice(0, 48), 40, y, { align: "center", maxWidth: 72 });
    y += 4;
  }
  if (data.isGstActive && data.sellerGstin) {
    doc.text(`GSTIN: ${data.sellerGstin}`, 40, y, { align: "center" });
    y += 4;
  }
  doc.text(`${data.docTitle} • ${data.invoiceNumber}`, 40, y, { align: "center" });
  y += 4;
  doc.text(`Date: ${data.invoiceDate} | Party: ${data.partyName}`, 40, y, { align: "center", maxWidth: 72 });
  if (data.fromPincode && data.toPincode) {
    y += 4;
    doc.text(
      `PIN: ${data.fromPincode} -> ${data.toPincode} (${data.distanceKm || 0} km)`,
      40,
      y,
      { align: "center", maxWidth: 72 }
    );
  }
  y += 5;
  doc.line(4, y, 76, y);
  y += 4;

  for (const it of data.items) {
    doc.setFont("helvetica", "bold");
    doc.text(it.name.slice(0, 32), 4, y);
    y += 3.5;
    doc.setFont("helvetica", "normal");
    doc.text(`${it.qty} ${it.unit} x ${fmt(it.rate)}`, 4, y);
    doc.text(`${cur}${fmt(it.total)}`, 76, y, { align: "right" });
    y += 4.5;
  }

  for (const add of data.additionalLedgers) {
    const sign = add.kind === "DISCOUNT" ? "-" : "+";
    doc.text(add.name.slice(0, 24), 4, y);
    doc.text(`${sign} ${cur}${fmt(add.amount + add.taxAmt)}`, 76, y, { align: "right" });
    y += 4;
  }

  doc.line(4, y, 76, y);
  y += 5;
  if (data.isGstActive) {
    doc.text(
      data.isInterState
        ? `IGST: ${cur}${fmt(data.igstTotal)}`
        : `CGST+SGST: ${cur}${fmt(data.cgstTotal + data.sgstTotal)}`,
      4,
      y
    );
    y += 4;
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.text("TOTAL", 4, y);
  doc.text(`${cur}${fmt(data.grandTotal)}`, 76, y, { align: "right" });
  y += 8;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.text("Thank you for your business!", 40, y, { align: "center" });

  const safeNum = (data.invoiceNumber || "POS-BILL").replace(/[^a-zA-Z0-9_-]/g, "_");
  doc.save(`${safeNum}_POS.pdf`);
}
