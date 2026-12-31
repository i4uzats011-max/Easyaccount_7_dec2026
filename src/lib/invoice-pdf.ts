import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import { formatDateDdMmYy } from "@/lib/date-format";
import type {
  InvoiceBackgroundTheme,
  InvoiceBorderStyle,
  InvoiceLayoutArchetype,
  QrSlotPosition,
} from "@/lib/features";
import {
  buildEInvoiceQrPayload,
  buildEwayBillQrPayload,
  buildUniversalCompanyInvoiceQrPayload,
  buildUpiPaymentUri,
  generateQrDataUrl,
} from "@/lib/invoice-qr";

export type LayoutArchetype = InvoiceLayoutArchetype;

export interface InvoiceTemplateSpec {
  id: string;
  name: string;
  industry: string;
  badge: string;
  layoutStyle: LayoutArchetype;
  accentRgb: [number, number, number];
  darkRgb: [number, number, number];
  softBgRgb: [number, number, number];
  defaultBorderStyle?: InvoiceBorderStyle;
  defaultBackgroundTheme?: InvoiceBackgroundTheme;
  defaultBorderHex?: string;
}

export const INVOICE_TEMPLATE_CATALOG: InvoiceTemplateSpec[] = [
  // -1. Authentic Tally Prime Grid + Trained from Your Real Uploaded Bills (13,207 PDFs: 58% Tally Grid, e-Invoice IRN, BillBook, EXIM Commercial)
  {
    id: "tally_prime_colourful",
    name: "Tally Prime Standard (Colourful Indigo)",
    industry: "General Business",
    badge: "Tally Colour",
    layoutStyle: "tally_prime",
    accentRgb: [76, 60, 206],
    darkRgb: [30, 27, 75],
    softBgRgb: [238, 242, 255],
    defaultBorderStyle: "thin_solid",
    defaultBackgroundTheme: "clean_white",
    defaultBorderHex: "#4c3cce",
  },
  {
    id: "tally_prime_exact_as_is",
    name: "TallyPrime Exact (As-Is Sec 31 Print)",
    industry: "General Business",
    badge: "Tally Exact",
    layoutStyle: "tally_prime_exact",
    accentRgb: [0, 0, 0],
    darkRgb: [0, 0, 0],
    softBgRgb: [255, 255, 255],
    defaultBorderStyle: "thin_solid",
    defaultBackgroundTheme: "clean_white",
    defaultBorderHex: "#000000",
  },
  {
    id: "tally_prime_emerald_einvoice",
    name: "Tally e-Invoice Pro (Teal & Emerald)",
    industry: "General Business",
    badge: "Trained • e-Inv",
    layoutStyle: "tally_prime",
    accentRgb: [15, 118, 110],
    darkRgb: [19, 78, 74],
    softBgRgb: [240, 253, 250],
    defaultBorderStyle: "thin_solid",
    defaultBackgroundTheme: "clean_white",
    defaultBorderHex: "#0f766e",
  },
  {
    id: "tally_prime_royal_amber",
    name: "Tally Prime Colourful (Navy & Gold)",
    industry: "Manufacturing & Industrial",
    badge: "Trained • B2B",
    layoutStyle: "tally_prime",
    accentRgb: [30, 58, 138],
    darkRgb: [15, 23, 42],
    softBgRgb: [254, 249, 195],
    defaultBorderStyle: "double_frame",
    defaultBackgroundTheme: "clean_white",
    defaultBorderHex: "#1e3a8a",
  },
  {
    id: "tally_prime_classic_bw",
    name: "Tally Prime Standard (Classic Monochrome)",
    industry: "General Business",
    badge: "Tally Classic",
    layoutStyle: "tally_prime",
    accentRgb: [51, 65, 85],
    darkRgb: [15, 23, 42],
    softBgRgb: [241, 245, 249],
    defaultBorderStyle: "thin_solid",
    defaultBackgroundTheme: "clean_white",
    defaultBorderHex: "#334155",
  },
  {
    id: "corpus_mybill_gst_trade",
    name: "Modern Trade GST (BillBook Trained)",
    industry: "Retail & FMCG",
    badge: "Trained • Trade",
    layoutStyle: "mybillbook_ornate",
    accentRgb: [37, 99, 235],
    darkRgb: [15, 23, 42],
    softBgRgb: [239, 246, 255],
    defaultBorderStyle: "thin_solid",
    defaultBackgroundTheme: "tinted_frame",
    defaultBorderHex: "#2563eb",
  },
  {
    id: "corpus_export_commercial_pro",
    name: "USI Commercial Invoice (Import / Export)",
    industry: "Import / Export & Customs",
    badge: "Trained • EXIM",
    layoutStyle: "tally_prime",
    accentRgb: [153, 27, 27],
    darkRgb: [69, 10, 10],
    softBgRgb: [254, 242, 242],
    defaultBorderStyle: "double_frame",
    defaultBackgroundTheme: "clean_white",
    defaultBorderHex: "#991b1b",
  },

  // 0. Flagship Showcase Designs (Ornate Classic, Traditional GST Grid, Executive Corporate SaaS)
  {
    id: "ornate_gold_mybill",
    name: "Ornate Gold Classic Frame",
    industry: "General Business",
    badge: "Flagship",
    layoutStyle: "mybillbook_ornate",
    accentRgb: [161, 136, 44],
    darkRgb: [30, 41, 59],
    softBgRgb: [252, 248, 227],
    defaultBorderStyle: "ornate_gold",
    defaultBackgroundTheme: "ornate_corner_frame",
    defaultBorderHex: "#c9a84c",
  },
  {
    id: "ornate_emerald_mybill",
    name: "Ornate Emerald Industrial",
    industry: "Manufacturing & Industrial",
    badge: "Ornate",
    layoutStyle: "mybillbook_ornate",
    accentRgb: [21, 128, 61],
    darkRgb: [15, 23, 42],
    softBgRgb: [220, 252, 231],
    defaultBorderStyle: "ornate_gold",
    defaultBackgroundTheme: "ornate_corner_frame",
    defaultBorderHex: "#d4af37",
  },
  {
    id: "ornate_indigo_mybill",
    name: "Ornate Indigo Royal",
    industry: "General Business",
    badge: "Royal",
    layoutStyle: "mybillbook_ornate",
    accentRgb: [76, 60, 206],
    darkRgb: [30, 27, 75],
    softBgRgb: [238, 242, 255],
    defaultBorderStyle: "double_frame",
    defaultBackgroundTheme: "ornate_corner_frame",
    defaultBorderHex: "#4c3cce",
  },
  {
    id: "billbook_classic_grid",
    name: "Traditional GST Bill Book Grid",
    industry: "Manufacturing & Industrial",
    badge: "Classic Grid",
    layoutStyle: "billbook_grid",
    accentRgb: [51, 65, 85],
    darkRgb: [15, 23, 42],
    softBgRgb: [241, 245, 249],
    defaultBorderStyle: "classic_grid",
    defaultBackgroundTheme: "ruled_ledger",
    defaultBorderHex: "#334155",
  },
  {
    id: "zoho_corporate_slate",
    name: "Executive Corporate SaaS",
    industry: "IT, SaaS & Consulting",
    badge: "Executive",
    layoutStyle: "minimal_clean",
    accentRgb: [30, 58, 138],
    darkRgb: [15, 23, 42],
    softBgRgb: [239, 246, 255],
    defaultBorderStyle: "thin_solid",
    defaultBackgroundTheme: "clean_white",
    defaultBorderHex: "#cbd5e1",
  },
  {
    id: "vyapar_gst_pro",
    name: "GST Pro Accent Stripe",
    industry: "Retail & FMCG",
    badge: "GST Pro",
    layoutStyle: "sidebar_accent",
    accentRgb: [220, 38, 38],
    darkRgb: [15, 23, 42],
    softBgRgb: [254, 242, 242],
    defaultBorderStyle: "corner_brackets",
    defaultBackgroundTheme: "tinted_frame",
    defaultBorderHex: "#dc2626",
  },
  {
    id: "razorpay_modern_clean",
    name: "Modern Fintech Gradient Header",
    industry: "IT, SaaS & Consulting",
    badge: "Fintech",
    layoutStyle: "banner",
    accentRgb: [15, 23, 42],
    darkRgb: [15, 23, 42],
    softBgRgb: [241, 245, 249],
    defaultBorderStyle: "thin_solid",
    defaultBackgroundTheme: "tinted_frame",
    defaultBorderHex: "#94a3b8",
  },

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
  { id: "mfg_packaging", name: "Packaging, Cartons & Polybag", industry: "Manufacturing & Industrial", badge: "Packaging", layoutStyle: "billbook_grid", accentRgb: [180, 83, 9], darkRgb: [120, 53, 15], softBgRgb: [255, 247, 237] },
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
  { id: "tex_wholesale", name: "Surat / Ludhiana Wholesale Textile", industry: "Textiles, Apparel & Footwear", badge: "Textile", layoutStyle: "mybillbook_ornate", accentRgb: [126, 34, 206], darkRgb: [88, 28, 135], softBgRgb: [250, 245, 255], defaultBorderStyle: "ornate_gold", defaultBackgroundTheme: "ornate_corner_frame" },
  { id: "tex_garments", name: "Apparel, Knitwear & Hosiery", industry: "Textiles, Apparel & Footwear", badge: "Apparel", layoutStyle: "banner", accentRgb: [225, 29, 72], darkRgb: [136, 19, 55], softBgRgb: [255, 241, 242] },
  { id: "tex_footwear", name: "Footwear & Leather Goods GST", industry: "Textiles, Apparel & Footwear", badge: "Footwear", layoutStyle: "minimal_clean", accentRgb: [120, 53, 15], darkRgb: [69, 26, 3], softBgRgb: [255, 251, 235] },

  // 8. Construction, Hardware & Electrical (4)
  { id: "const_tiles", name: "Tiles, Sanitaryware & Marble", industry: "Construction, Hardware & Electrical", badge: "Tiles", layoutStyle: "tally_boxed", accentRgb: [87, 83, 78], darkRgb: [41, 37, 36], softBgRgb: [245, 245, 244] },
  { id: "const_electrical", name: "Cables, Switchgear & LED", industry: "Construction, Hardware & Electrical", badge: "Electrical", layoutStyle: "banner", accentRgb: [234, 88, 12], darkRgb: [124, 45, 18], softBgRgb: [255, 247, 237] },
  { id: "const_cement", name: "Cement, TMT Steel & Aggregates", industry: "Construction, Hardware & Electrical", badge: "Infra", layoutStyle: "billbook_grid", accentRgb: [71, 85, 105], darkRgb: [30, 41, 59], softBgRgb: [248, 250, 252] },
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
  { id: "hosp_jewels", name: "Jewellery & Hallmarked Bullion", industry: "Logistics, Hospitality & Specialty", badge: "Jewels", layoutStyle: "mybillbook_ornate", accentRgb: [161, 98, 7], darkRgb: [113, 63, 18], softBgRgb: [254, 252, 232], defaultBorderStyle: "ornate_gold", defaultBackgroundTheme: "ornate_corner_frame" },
  { id: "hosp_solar", name: "Solar EPC & Renewable Energy", industry: "Logistics, Hospitality & Specialty", badge: "Solar", layoutStyle: "banner", accentRgb: [21, 128, 61], darkRgb: [20, 83, 45], softBgRgb: [240, 253, 244] },
  { id: "hosp_agri", name: "Agri, Seeds, Fertilizer & Mandi", industry: "Logistics, Hospitality & Specialty", badge: "Agri", layoutStyle: "billbook_grid", accentRgb: [63, 98, 18], darkRgb: [54, 83, 20], softBgRgb: [247, 254, 231] },
  // 11. Universal Printed & Handwritten Billbook Formats (Added from Google Format Survey)
  { id: "handwritten_cash_memo", name: "Indian Cash Memo / Red BillBook Slip", industry: "General Business", badge: "Cash Memo", layoutStyle: "billbook_grid", accentRgb: [185, 28, 28], darkRgb: [127, 29, 29], softBgRgb: [254, 242, 242], defaultBorderStyle: "double_frame", defaultBackgroundTheme: "ruled_ledger", defaultBorderHex: "#b91c1c" },
  { id: "contractor_carbon_pad", name: "Contractor / Trade Carbon Pad (F.O.B.)", industry: "Construction, Hardware & Electrical", badge: "Trade Pad", layoutStyle: "tally_boxed", accentRgb: [37, 99, 235], darkRgb: [30, 58, 138], softBgRgb: [239, 246, 255], defaultBorderStyle: "classic_grid", defaultBackgroundTheme: "clean_white", defaultBorderHex: "#2563eb" },
  { id: "global_remittance_saas", name: "Corporate Bill+Ship & Remittance Stub", industry: "IT, SaaS & Consulting", badge: "Global", layoutStyle: "minimal_clean", accentRgb: [15, 118, 110], darkRgb: [19, 78, 74], softBgRgb: [240, 253, 250], defaultBorderStyle: "thin_solid", defaultBackgroundTheme: "clean_white", defaultBorderHex: "#0f766e" },
  { id: "handwritten_gst_slip", name: "Handwritten GST Tax Invoice Book", industry: "Retail & FMCG", badge: "GST Book", layoutStyle: "billbook_grid", accentRgb: [55, 48, 163], darkRgb: [30, 27, 75], softBgRgb: [238, 242, 255], defaultBorderStyle: "classic_grid", defaultBackgroundTheme: "ruled_ledger", defaultBorderHex: "#3730a3" },
];

export type InvoiceFormatId = string;

export function getInvoiceTemplate(formatId: string): InvoiceTemplateSpec {
  return INVOICE_TEMPLATE_CATALOG.find((t) => t.id === formatId) ?? INVOICE_TEMPLATE_CATALOG[0];
}

export interface PdfInvoiceData {
  format: InvoiceFormatId;
  docTitle: string;
  copyBadge?: string;
  invoiceNumber: string;
  invoiceDate: string;
  effectiveDate?: string;
  partyBillNo?: string;
  partyBillDate?: string;
  dueDate: string;
  serviceFromDate?: string;
  serviceToDate?: string;
  currencyCode?: string;
  currencyPrefix?: string;
  exchangeRate?: number;
  sellerName: string;
  sellerCode: string;
  sellerTagline?: string;
  sellerAddress?: string;
  sellerGstin?: string | null;
  sellerPan?: string;
  sellerState?: string;
  sellerPincode?: string;
  sellerPhone?: string;
  sellerEmail?: string;
  sellerWebsite?: string;
  sellerUdyamNo?: string;
  isGstActive: boolean;
  isRcm?: boolean;
  partyName: string;
  partyRegType?: string;
  partyGstin?: string;
  partyPan?: string;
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
  cessTotal?: number;
  roundOff: number;
  grandTotal: number;
  receivedAmount?: number;
  previousBalance?: number;
  amountInWords: string;
  referenceNo?: string;
  notes?: string;
  vehicleNo?: string;
  driverMobile?: string;
  lrNo?: string;
  transporterName?: string;
  transporterId?: string;
  fromPincode?: string;
  toPincode?: string;
  distanceKm?: number | null;
  ewayBillNo?: string;
  ewayDate?: string;
  ewayValidUntil?: string;
  ewayQrPayload?: string;
  irnNo?: string;
  irnAckNo?: string;
  irnAckDate?: string;
  irnSignedQr?: string;
  publicShareId?: string;
  publicShareBaseUrl?: string;
  bankDetails?: string;
  bankHolderName?: string;
  bankName?: string;
  bankAccountNo?: string;
  bankIfsc?: string;
  bankBranch?: string;
  terms?: string;
  logoDataUrl?: string;
  logoPosition?: "LEFT" | "CENTER" | "RIGHT";
  logoSizePx?: number;
  showLogo?: boolean;
  signatureDataUrl?: string;
  showHsnSummary?: boolean;
  showBankDetails?: boolean;
  showSignature?: boolean;
  showBalanceLines?: boolean;
  showReverseChargeLine?: boolean;
  headerSubTitle?: string;
  footerDeclaration?: string;
  // Background, Colors, Watermark & Borders
  accentHex?: string;
  darkHex?: string;
  softBgHex?: string;
  pageBgHex?: string;
  borderColorHex?: string;
  backgroundTheme?: InvoiceBackgroundTheme;
  backgroundImageDataUrl?: string;
  backgroundImageOpacity?: number;
  watermarkText?: string;
  watermarkOpacity?: number;
  watermarkUseLogo?: boolean;
  borderStyle?: InvoiceBorderStyle;
  // 4-QR Suite (individual On/Off + custom position + size)
  showQrEinvoice?: boolean;
  showQrEway?: boolean;
  showQrPayment?: boolean;
  showQrCompanyInfo?: boolean;
  qrPosEinvoice?: QrSlotPosition;
  qrPosEway?: QrSlotPosition;
  qrPosPayment?: QrSlotPosition;
  qrPosCompanyInfo?: QrSlotPosition;
  qrSizeMm?: number;
  upiId?: string;
  upiPayeeName?: string;
  upiLockInvoiceAmount?: boolean;
  upiNotePrefix?: string;
  companyQrIncludeContact?: boolean;
  companyQrIncludeBank?: boolean;
  companyQrIncludeUpi?: boolean;
  companyQrIncludeItems?: boolean;
  companyQrMode?: "smart_public_url" | "erp_json";
  customTemplateSpec?: InvoiceTemplateSpec;
}

interface ResolvedQrItem {
  key: "einvoice" | "eway" | "payment" | "company";
  indexNo: number;
  label: string;
  captionLine1: string;
  captionLine2: string;
  position: QrSlotPosition;
  dataUrl: string;
}

export function hexToRgbTuple(hex: string | undefined, fallback: [number, number, number] = [76, 60, 206]): [number, number, number] {
  const clean = (hex || "").replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function lightenRgb(rgb: [number, number, number], factor = 0.88): [number, number, number] {
  return [
    Math.round(rgb[0] + (255 - rgb[0]) * factor),
    Math.round(rgb[1] + (255 - rgb[1]) * factor),
    Math.round(rgb[2] + (255 - rgb[2]) * factor),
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

function inferImageFormat(dataUrl: string): "PNG" | "JPEG" | "WEBP" {
  if (dataUrl.includes("image/png")) return "PNG";
  if (dataUrl.includes("image/webp")) return "WEBP";
  return "JPEG";
}

function drawCornerFlourish(
  doc: jsPDF,
  cx: number,
  cy: number,
  sx: 1 | -1,
  sy: 1 | -1,
  color: [number, number, number]
) {
  doc.setDrawColor(color[0], color[1], color[2]);
  doc.setFillColor(color[0], color[1], color[2]);
  doc.setLineWidth(0.35);
  // Decorative L-scroll matching classic ornate invoice borders
  doc.line(cx, cy, cx + sx * 12, cy);
  doc.line(cx, cy, cx, cy + sy * 12);
  doc.line(cx + sx * 2.2, cy + sy * 2.2, cx + sx * 9, cy + sy * 2.2);
  doc.line(cx + sx * 2.2, cy + sy * 2.2, cx + sx * 2.2, cy + sy * 9);
  doc.circle(cx + sx * 12.6, cy, 0.7, "F");
  doc.circle(cx, cy + sy * 12.6, 0.7, "F");
  doc.circle(cx + sx * 2.2, cy + sy * 2.2, 0.9, "S");
  doc.circle(cx + sx * 5.2, cy + sy * 5.2, 0.55, "F");
}

function drawPageBackgroundAndBorder(
  doc: jsPDF,
  pageW: number,
  pageH: number,
  data: PdfInvoiceData,
  accent: [number, number, number],
  soft: [number, number, number],
  borderColor: [number, number, number],
  bgTheme: InvoiceBackgroundTheme,
  borderStyle: InvoiceBorderStyle
) {
  // 1. Page background fill
  if (data.pageBgHex && /^#?[0-9a-fA-F]{6}$/.test(data.pageBgHex.trim())) {
    const bg = hexToRgbTuple(data.pageBgHex, [255, 255, 255]);
    doc.setFillColor(bg[0], bg[1], bg[2]);
    doc.rect(0, 0, pageW, pageH, "F");
  } else if (bgTheme === "tinted_frame") {
    const ultraSoft = lightenRgb(soft, 0.55);
    doc.setFillColor(ultraSoft[0], ultraSoft[1], ultraSoft[2]);
    doc.rect(0, 0, pageW, pageH, "F");
    doc.setFillColor(255, 255, 255);
    doc.rect(8, 8, pageW - 16, pageH - 16, "F");
  }

  // 2. Subtle ruled ledger lines across body
  if (bgTheme === "ruled_ledger") {
    doc.setDrawColor(236, 240, 245);
    doc.setLineWidth(0.15);
    for (let yy = 52; yy < pageH - 22; yy += 8) {
      doc.line(10, yy, pageW - 10, yy);
    }
  }

  // 3. Custom uploaded background image / letterhead theme
  if (bgTheme === "custom_image" && data.backgroundImageDataUrl?.startsWith("data:image/")) {
    try {
      const gState = (doc as unknown as { GState?: new (opts: { opacity: number }) => unknown }).GState;
      const setGState = (doc as unknown as { setGState?: (s: unknown) => void }).setGState;
      const op = Math.max(0.03, Math.min(0.45, data.backgroundImageOpacity ?? 0.12));
      if (gState && setGState) setGState.call(doc, new gState({ opacity: op }));
      doc.addImage(
        data.backgroundImageDataUrl,
        inferImageFormat(data.backgroundImageDataUrl),
        0,
        0,
        pageW,
        pageH
      );
      if (gState && setGState) setGState.call(doc, new gState({ opacity: 1 }));
    } catch {
      // ignore malformed background image
    }
  }

  // 4. Watermark (text or logo)
  const wmText = (data.watermarkText || (bgTheme === "subtle_watermark" ? data.sellerName : "")).trim();
  if (wmText || (data.watermarkUseLogo && data.logoDataUrl?.startsWith("data:image/"))) {
    try {
      const gState = (doc as unknown as { GState?: new (opts: { opacity: number }) => unknown }).GState;
      const setGState = (doc as unknown as { setGState?: (s: unknown) => void }).setGState;
      const op = Math.max(0.03, Math.min(0.22, data.watermarkOpacity ?? 0.08));
      if (gState && setGState) setGState.call(doc, new gState({ opacity: op }));

      if (data.watermarkUseLogo && data.logoDataUrl?.startsWith("data:image/")) {
        doc.addImage(
          data.logoDataUrl,
          inferImageFormat(data.logoDataUrl),
          pageW / 2 - 38,
          pageH / 2 - 38,
          76,
          76
        );
      } else if (wmText) {
        doc.setTextColor(accent[0], accent[1], accent[2]);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(34);
        doc.text(wmText.slice(0, 26).toUpperCase(), pageW / 2, pageH / 2 + 12, {
          align: "center",
          angle: 35,
        });
      }
      if (gState && setGState) setGState.call(doc, new gState({ opacity: 1 }));
    } catch {
      // GState optional fallback
    }
  }

  // 5. Industry Border Style
  const m = 6.5;
  if (borderStyle === "thin_solid") {
    doc.setDrawColor(borderColor[0], borderColor[1], borderColor[2]);
    doc.setLineWidth(0.35);
    doc.rect(m, m, pageW - m * 2, pageH - m * 2);
  } else if (borderStyle === "double_frame") {
    doc.setDrawColor(borderColor[0], borderColor[1], borderColor[2]);
    doc.setLineWidth(0.45);
    doc.rect(m, m, pageW - m * 2, pageH - m * 2);
    doc.setLineWidth(0.2);
    doc.rect(m + 2, m + 2, pageW - (m + 2) * 2, pageH - (m + 2) * 2);
  } else if (borderStyle === "ornate_gold") {
    const gold: [number, number, number] = data.borderColorHex
      ? hexToRgbTuple(data.borderColorHex, [196, 162, 76])
      : [196, 162, 76];
    doc.setDrawColor(gold[0], gold[1], gold[2]);
    doc.setLineWidth(0.3);
    doc.rect(m, m, pageW - m * 2, pageH - m * 2);
    doc.setLineWidth(0.18);
    doc.rect(m + 1.8, m + 1.8, pageW - (m + 1.8) * 2, pageH - (m + 1.8) * 2);
    drawCornerFlourish(doc, m, m, 1, 1, gold);
    drawCornerFlourish(doc, pageW - m, m, -1, 1, gold);
    drawCornerFlourish(doc, m, pageH - m, 1, -1, gold);
    drawCornerFlourish(doc, pageW - m, pageH - m, -1, -1, gold);
  } else if (borderStyle === "corner_brackets") {
    doc.setDrawColor(borderColor[0], borderColor[1], borderColor[2]);
    doc.setLineWidth(0.9);
    const L = 14;
    // Top-left
    doc.line(m, m, m + L, m);
    doc.line(m, m, m, m + L);
    // Top-right
    doc.line(pageW - m, m, pageW - m - L, m);
    doc.line(pageW - m, m, pageW - m, m + L);
    // Bottom-left
    doc.line(m, pageH - m, m + L, pageH - m);
    doc.line(m, pageH - m, m, pageH - m - L);
    // Bottom-right
    doc.line(pageW - m, pageH - m, pageW - m - L, pageH - m);
    doc.line(pageW - m, pageH - m, pageW - m, pageH - m - L);
  } else if (borderStyle === "classic_grid") {
    doc.setDrawColor(borderColor[0], borderColor[1], borderColor[2]);
    doc.setLineWidth(0.55);
    doc.rect(8, 8, pageW - 16, pageH - 16);
  }
  doc.setLineWidth(0.2);
}

async function resolveAllQrItems(data: PdfInvoiceData): Promise<{
  qrs: ResolvedQrItem[];
  universalPayload: string;
}> {
  const showEinv = data.showQrEinvoice ?? Boolean(data.irnNo || data.irnSignedQr);
  const showEway = data.showQrEway ?? Boolean(data.ewayBillNo || data.ewayQrPayload);
  const showPay = data.showQrPayment ?? Boolean(data.upiId);
  const showComp = data.showQrCompanyInfo ?? true;

  const universalPayload = buildUniversalCompanyInvoiceQrPayload({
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
    companyQrMode: data.companyQrMode,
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
    ewayValidUntil: data.ewayValidUntil,
    vehicleNo: data.vehicleNo,
    irnNo: data.irnNo,
    irnAckNo: data.irnAckNo,
    irnAckDate: data.irnAckDate,
    partyName: data.partyName,
    partyGstin: data.partyGstin,
    items: data.items,
  });

  // Always compute compact ERP JSON payload for PDF metadata embedding (zero-OCR re-import!)
  const erpMetadataPayload =
    universalPayload.startsWith("MYACC1:")
      ? universalPayload
      : buildUniversalCompanyInvoiceQrPayload({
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
          publicShareId: data.publicShareId,
          companyQrMode: "erp_json",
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
          ewayValidUntil: data.ewayValidUntil,
          vehicleNo: data.vehicleNo,
          irnNo: data.irnNo,
          irnAckNo: data.irnAckNo,
          irnAckDate: data.irnAckDate,
          partyName: data.partyName,
          partyGstin: data.partyGstin,
          items: data.items,
        });

  const qrs: ResolvedQrItem[] = [];

  if (showEinv && (data.irnNo || data.irnSignedQr)) {
    const einv = buildEInvoiceQrPayload({
      irnNo: data.irnNo,
      irnSignedQr: data.irnSignedQr,
      irnAckNo: data.irnAckNo,
      irnAckDate: data.irnAckDate,
      sellerGstin: data.sellerGstin,
      buyerGstin: data.partyGstin,
      invoiceNumber: data.invoiceNumber,
      invoiceDate: data.invoiceDate,
      grandTotal: data.grandTotal,
      mainHsn: data.items[0]?.hsnCode,
      itemCount: data.items.length,
    });
    const img = einv.payload ? await generateQrDataUrl(einv.payload, { width: 220, margin: 1 }) : "";
    if (img) {
      qrs.push({
        key: "einvoice",
        indexNo: 1,
        label: "1. e-Invoice IRN QR",
        captionLine1: data.irnNo ? `IRN: ${data.irnNo.slice(0, 14)}...` : "IRP Signed QR",
        captionLine2: data.irnAckNo ? `Ack: ${data.irnAckNo}` : (data.irnAckDate ? formatDateDdMmYy(data.irnAckDate) : "GST Rule 48(4)"),
        position: data.qrPosEinvoice ?? "TOP_RIGHT",
        dataUrl: img,
      });
    }
  }

  if (showEway && (data.ewayBillNo || data.ewayQrPayload)) {
    const ewb = buildEwayBillQrPayload({
      ewayBillNo: data.ewayBillNo,
      ewayQrPayload: data.ewayQrPayload,
      sellerGstin: data.sellerGstin,
      ewayDate: data.ewayDate || data.invoiceDate,
      validUntil: data.ewayValidUntil,
      vehicleNo: data.vehicleNo,
      docNo: data.invoiceNumber,
      distanceKm: data.distanceKm,
    });
    const img = ewb.payload ? await generateQrDataUrl(ewb.payload, { width: 220, margin: 1 }) : "";
    if (img) {
      qrs.push({
        key: "eway",
        indexNo: 2,
        label: "2. e-Way Bill QR",
        captionLine1: `EWB: ${data.ewayBillNo || "Linked"}`,
        captionLine2: data.ewayValidUntil
          ? `Valid: ${data.ewayValidUntil}`
          : data.vehicleNo
            ? `Veh: ${data.vehicleNo}`
            : "NIC Rule 138",
        position: data.qrPosEway ?? "FOOTER_LEFT",
        dataUrl: img,
      });
    }
  }

  if (showPay && data.upiId && data.upiId.includes("@")) {
    const upiUri = buildUpiPaymentUri({
      upiId: data.upiId,
      payeeName: data.upiPayeeName || data.sellerName,
      amount: data.grandTotal,
      lockAmount: data.upiLockInvoiceAmount !== false,
      invoiceNumber: data.invoiceNumber,
      notePrefix: data.upiNotePrefix || "Inv",
      currencyCode: data.currencyCode,
    });
    const img = upiUri ? await generateQrDataUrl(upiUri, { width: 220, margin: 1 }) : "";
    if (img) {
      qrs.push({
        key: "payment",
        indexNo: 3,
        label: "3. Pay via UPI QR",
        captionLine1: data.upiId.slice(0, 22),
        captionLine2:
          data.upiLockInvoiceAmount !== false
            ? `${pdfCurPrefix(data)}${data.grandTotal.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
            : "PhonePe / GPay / Paytm",
        position: data.qrPosPayment ?? "FOOTER_CENTER",
        dataUrl: img,
      });
    }
  }

  if (showComp && universalPayload) {
    const img = await generateQrDataUrl(universalPayload, { width: 260, margin: 1 });
    if (img) {
      qrs.push({
        key: "company",
        indexNo: 4,
        label: "4. Company & ERP QR",
        captionLine1: data.publicShareId ? `ID: ${data.publicShareId}` : data.sellerGstin || data.sellerCode,
        captionLine2: data.publicShareId ? "Scan: View / Download / Pay" : "Upload to Auto-Enter",
        position: data.qrPosCompanyInfo ?? "FOOTER_RIGHT",
        dataUrl: img,
      });
    }
  }

  return { qrs, universalPayload: erpMetadataPayload };
}

function drawQrCard(
  doc: jsPDF,
  qr: ResolvedQrItem,
  x: number,
  y: number,
  sizeMm: number,
  accent: [number, number, number]
) {
  const pad = 1.6;
  const cardW = sizeMm + pad * 2 + 4;
  const cardH = sizeMm + 11.5;

  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.25);
  doc.roundedRect(x, y, cardW, cardH, 1.2, 1.2, "FD");

  doc.setFont("helvetica", "bold");
  doc.setFontSize(5.5);
  doc.setTextColor(accent[0], accent[1], accent[2]);
  doc.text(qr.label, x + cardW / 2, y + 3, { align: "center", maxWidth: cardW - 2 });

  try {
    doc.addImage(qr.dataUrl, "PNG", x + (cardW - sizeMm) / 2, y + 4.1, sizeMm, sizeMm);
  } catch {
    // skip invalid QR image
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(5.3);
  doc.setTextColor(15, 23, 42);
  doc.text(qr.captionLine1.slice(0, 24), x + cardW / 2, y + sizeMm + 6.9, {
    align: "center",
    maxWidth: cardW - 2,
  });
  doc.setFont("helvetica", "normal");
  doc.setFontSize(4.9);
  doc.setTextColor(71, 85, 105);
  doc.text(qr.captionLine2.slice(0, 28), x + cardW / 2, y + sizeMm + 9.8, {
    align: "center",
    maxWidth: cardW - 2,
  });

  return { width: cardW, height: cardH };
}

function buildBankLines(data: PdfInvoiceData): string[] {
  const lines: string[] = [];
  if (data.bankHolderName || data.bankName || data.bankAccountNo || data.bankIfsc) {
    if (data.bankHolderName) lines.push(`Name: ${data.bankHolderName}`);
    if (data.bankIfsc) lines.push(`IFSC: ${data.bankIfsc}`);
    if (data.bankAccountNo) lines.push(`Account No: ${data.bankAccountNo}`);
    if (data.bankName) lines.push(`Bank: ${data.bankName}${data.bankBranch ? `, ${data.bankBranch}` : ""}`);
  } else if (data.bankDetails) {
    lines.push(...data.bankDetails.split(/\s*•\s*|\n/).filter(Boolean));
  }
  return lines;
}

/**
 * Formats an actual postal address simply without redundant `State:`/`PIN:`/`Code:`
 * prefixes or duplicate tokens already present inside `address`.
 */
export function formatSimpleAddress(
  address?: string | null,
  state?: string | null,
  pincode?: string | null
): string {
  const base = (address || "").trim().replace(/\s+/g, " ").replace(/[,;\s]+$/, "");
  const pin = (pincode || "").replace(/\D/g, "").slice(0, 6);
  const rawState = (state || "").trim();
  const st = rawState && !/^\d+$/.test(rawState) ? rawState : "";

  if (!base) {
    return [st, pin].filter(Boolean).join(" - ");
  }

  const parts: string[] = [base];
  const lower = base.toLowerCase();
  if (st && !lower.includes(st.toLowerCase())) {
    parts.push(st);
  }
  if (pin && !base.includes(pin)) {
    parts.push(pin);
  }
  return parts.join(", ");
}

/**
 * Formats the complete statutory supplier legal address (CGST Rule 46(a))
 * including State, GST State Code, and PIN Code without duplicating tokens
 * already present in `sellerAddress`. Non-GST businesses get the simple actual
 * address without statutory prefixes. Returns "" if address is blank.
 */
export function formatFullSellerAddress(
  data: Pick<
    PdfInvoiceData,
    "sellerAddress" | "sellerState" | "sellerPincode" | "sellerGstin" | "isGstActive"
  >
): string {
  const base = (data.sellerAddress || "").trim().replace(/\s+/g, " ");
  if (!base) return "";
  if (!data.isGstActive) {
    return formatSimpleAddress(base, data.sellerState, data.sellerPincode);
  }
  const lower = base.toLowerCase();
  const parts: string[] = [base.replace(/[,;\s]+$/, "")];

  const pin = (data.sellerPincode || "").replace(/\D/g, "").slice(0, 6);
  if (pin && !base.includes(pin)) {
    parts.push(`PIN: ${pin}`);
  }

  const stateCode =
    data.sellerGstin && /^\d{2}/.test(data.sellerGstin.trim())
      ? data.sellerGstin.trim().slice(0, 2)
      : "";
  const st = (data.sellerState || "").trim();
  if (st && !lower.includes(st.toLowerCase())) {
    parts.push(stateCode ? `${st} (${stateCode})` : st);
  } else if (stateCode && !new RegExp(`\\(${stateCode}\\)|code\\s*:?\\s*${stateCode}\\b`, "i").test(base)) {
    parts.push(`State Code: ${stateCode}`);
  }
  return parts.join(", ");
}

/**
 * Formats a complete statutory address (CGST Section 31 / Rule 46) for ANY party block
 * (Seller Registered, Dispatch From, Consignee / Ship To, Buyer / Bill To), including
 * PIN Code, State Name, and 2-digit GST State Code without duplicating existing tokens.
 */
export function formatFullStatutoryAddress(
  address?: string | null,
  state?: string | null,
  pincode?: string | null,
  gstin?: string | null,
  isGstActive = true
): string {
  const base = (address || "").trim().replace(/\s+/g, " ").replace(/[,;\s]+$/, "");
  const pin = (pincode || "").replace(/\D/g, "").slice(0, 6);
  const rawState = (state || "").trim();
  const st = rawState && !/^\d+$/.test(rawState) ? rawState : "";
  const stateCode = gstin && /^\d{2}/.test(gstin.trim()) ? gstin.trim().slice(0, 2) : "";
  if (!isGstActive) {
    return formatSimpleAddress(base, st, pin);
  }
  const parts: string[] = [];
  if (base) parts.push(base);
  const lower = base.toLowerCase();
  if (pin && !base.includes(pin)) {
    parts.push(`PIN: ${pin}`);
  }
  if (st && !lower.includes(st.toLowerCase())) {
    parts.push(stateCode ? `${st}, Code : ${stateCode}` : st);
  } else if (stateCode && !new RegExp(`\\(${stateCode}\\)|code\\s*:?\\s*${stateCode}\\b`, "i").test(base)) {
    parts.push(`Code : ${stateCode}`);
  }
  return parts.join(", ");
}

/**
 * Converts an INR amount to authentic TallyPrime words (Crore / Lakh / Thousand / Hundred / Paise).
 */
export function inrAmountInWords(rawAmount: number, currencyLabel = "INR"): string {
  const amt = Math.max(0, Number(rawAmount || 0));
  const rupees = Math.floor(amt);
  const paise = Math.round((amt - rupees) * 100);
  const ones = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
    "Seventeen", "Eighteen", "Nineteen",
  ];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const twoDigits = (n: number): string =>
    n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? ` ${ones[n % 10]}` : ""}`;
  const threeDigits = (n: number): string => {
    if (n === 0) return "";
    if (n < 100) return twoDigits(n);
    return `${ones[Math.floor(n / 100)]} Hundred${n % 100 ? ` ${twoDigits(n % 100)}` : ""}`;
  };
  const intToWords = (n: number): string => {
    if (n === 0) return "Zero";
    const cr = Math.floor(n / 10000000);
    const lk = Math.floor((n % 10000000) / 100000);
    const th = Math.floor((n % 100000) / 1000);
    const rem = n % 1000;
    const chunks: string[] = [];
    if (cr) chunks.push(`${intToWords(cr)} Crore`);
    if (lk) chunks.push(`${twoDigits(lk)} Lakh`);
    if (th) chunks.push(`${twoDigits(th)} Thousand`);
    if (rem) chunks.push(threeDigits(rem));
    return chunks.join(" ");
  };
  const cur = currencyLabel.trim() || "INR";
  return paise > 0
    ? `${cur} ${intToWords(rupees)} and ${twoDigits(paise)} paise Only`
    : `${cur} ${intToWords(rupees)} Only`;
}

export interface GstRule46ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

/**
 * Validates mandatory particulars of a Tax Invoice under CGST Rule 46, 2017.
 * Non-GST bills return `{ ok: true, errors: [], warnings: [] }`.
 */
export function validateGstRule46Invoice(data: PdfInvoiceData): GstRule46ValidationResult {
  if (!data.isGstActive) {
    return { ok: true, errors: [], warnings: [] };
  }
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!(data.sellerName || "").trim()) {
    errors.push("CGST Rule 46(a): Supplier name is mandatory.");
  }
  if (!formatFullSellerAddress(data)) {
    errors.push("CGST Rule 46(a): Supplier registered address is mandatory on a GST Tax Invoice.");
  }
  const gstin = (data.sellerGstin || "").trim().toUpperCase();
  if (!/^[0-9A-Z]{15}$/.test(gstin)) {
    errors.push("CGST Rule 46(a): Valid 15-character Supplier GSTIN is mandatory.");
  }
  const invNo = (data.invoiceNumber || "").trim();
  if (!invNo) {
    errors.push("CGST Rule 46(b): Consecutive invoice serial number is mandatory.");
  } else if (invNo.length > 16) {
    warnings.push(`CGST Rule 46(b): Invoice number "${invNo}" exceeds 16 characters (${invNo.length}).`);
  }
  if (!(data.invoiceDate || "").trim()) {
    errors.push("CGST Rule 46(c): Date of issue is mandatory.");
  }
  if (!(data.partyName || "").trim()) {
    errors.push("CGST Rule 46(d)/(e): Recipient name is mandatory.");
  }
  if (!(data.placeOfSupply || "").trim()) {
    warnings.push("CGST Rule 46(m): Place of supply should be explicitly stated.");
  }
  if (data.items.some((it) => !(it.hsnCode || "").trim())) {
    warnings.push("CGST Rule 46(g): One or more items are missing HSN/SAC code.");
  }
  return { ok: errors.length === 0, errors, warnings };
}

/**
 * Generates & downloads a fully styled Invoice PDF with custom background themes, borders,
 * watermarks, logo, digital signature, Bank details, all 8 real layout archetypes, AND the
 * configurable 4-QR suite (e-Invoice IRN QR, E-Way Bill QR, UPI Payment QR, Universal Company + NanoID QR).
 * Embeds `MYACC1:` payload in PDF Keywords metadata for instant zero-OCR re-import!
 */
export async function downloadBeautifulInvoicePdf(data: PdfInvoiceData): Promise<void> {
  const tpl = data.customTemplateSpec ?? getInvoiceTemplate(data.format);
  const { qrs, universalPayload } = await resolveAllQrItems(data);

  if (tpl.layoutStyle === "thermal_pos") {
    generateThermalReceiptPdf(data, qrs, universalPayload);
    return;
  }

  if (tpl.layoutStyle === "tally_prime_exact") {
    generateTallyPrimeExactPdf(data, qrs, universalPayload);
    return;
  }

  if (tpl.layoutStyle === "tally_prime") {
    generateTallyPrimePdf(data, tpl, qrs, universalPayload);
    return;
  }

  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const accent = data.accentHex ? hexToRgbTuple(data.accentHex, tpl.accentRgb) : tpl.accentRgb;
  const dark = data.darkHex ? hexToRgbTuple(data.darkHex, tpl.darkRgb) : tpl.darkRgb;
  const soft = data.softBgHex ? hexToRgbTuple(data.softBgHex, tpl.softBgRgb) : tpl.softBgRgb;
  const borderColor = data.borderColorHex
    ? hexToRgbTuple(data.borderColorHex, accent)
    : tpl.defaultBorderHex
      ? hexToRgbTuple(tpl.defaultBorderHex, accent)
      : accent;
  const bgTheme: InvoiceBackgroundTheme =
    data.backgroundTheme ?? tpl.defaultBackgroundTheme ?? "clean_white";
  const borderStyle: InvoiceBorderStyle =
    data.borderStyle ??
    tpl.defaultBorderStyle ??
    (tpl.layoutStyle === "tally_boxed" || tpl.layoutStyle === "export_customs"
      ? "double_frame"
      : tpl.layoutStyle === "billbook_grid"
        ? "classic_grid"
        : tpl.layoutStyle === "mybillbook_ornate"
          ? "ornate_gold"
          : "none");

  // Embed compact MYACC1 ERP payload in PDF metadata for instant zero-OCR re-import
  try {
    doc.setProperties({
      title: `${data.docTitle} ${data.invoiceNumber}`,
      subject: data.publicShareId ? `Invoice NanoID: ${data.publicShareId}` : data.sellerName,
      author: data.sellerName,
      keywords: universalPayload,
      creator: "EasyAccount Cloud ERP",
    });
  } catch {
    // ignore metadata issues
  }

  const cur = pdfCurPrefix(data);
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 12.5;
  const contentWidth = pageWidth - margin * 2;
  const fmt = (n: number) =>
    n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  drawPageBackgroundAndBorder(doc, pageWidth, pageHeight, data, accent, soft, borderColor, bgTheme, borderStyle);

  // Header Logo Helper
  const hasLogo = data.showLogo !== false && Boolean(data.logoDataUrl && data.logoDataUrl.startsWith("data:image/"));
  const logoPos = data.logoPosition ?? "LEFT";
  const logoMm = Math.max(12, Math.min(26, ((data.logoSizePx ?? 64) / 64) * 18));
  const drawHeaderLogo = (x: number, y: number, size = logoMm) => {
    if (!hasLogo || !data.logoDataUrl) return;
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(x - 0.6, y - 0.6, size + 1.2, size + 1.2, 1.2, 1.2, "F");
      doc.addImage(data.logoDataUrl, inferImageFormat(data.logoDataUrl), x, y, size, size);
    } catch {
      // ignore invalid logo image
    }
  };

  // Separate QRs placed in Header vs Footer
  const topLeftQrs = qrs.filter((q) => q.position === "TOP_LEFT");
  const topRightQrs = qrs.filter((q) => q.position === "TOP_RIGHT");
  const footerLeftQrs = qrs.filter((q) => q.position === "FOOTER_LEFT");
  const footerCenterQrs = qrs.filter((q) => q.position === "FOOTER_CENTER");
  const footerRightQrs = qrs.filter((q) => q.position === "FOOTER_RIGHT");

  const qrSizeMm = Math.max(14, Math.min(34, data.qrSizeMm ?? 19));
  const topQrSizeMm = Math.min(qrSizeMm, 17);
  const copyBadge = (data.copyBadge ?? "ORIGINAL FOR RECIPIENT").trim();

  let cursorY = 12;
  const fullSellerAddress = formatFullSellerAddress(data);
  const sellerAddressMissing = Boolean(data.isGstActive && !fullSellerAddress);
  const RULE_46_MISSING_MSG = "SUPPLIER ADDRESS MISSING — CGST Rule 46(a) Violation! Update Company Master.";
  const fmtInvDate = formatDateDdMmYy(data.invoiceDate);
  const fmtDueDate = formatDateDdMmYy(data.dueDate);

  // ==================== HEADER BY LAYOUT ARCHETYPE ====================
  if (tpl.layoutStyle === "banner") {
    let leftX = margin;
    if (topLeftQrs.length > 0) leftX += topQrSizeMm + 8;
    else if (hasLogo && logoPos === "LEFT") leftX += Math.min(logoMm, 17) + 3.5;

    let rightEdge = pageWidth - margin;
    if (topRightQrs.length > 0) rightEdge -= topQrSizeMm + 7.2 + 3;
    else if (hasLogo && logoPos === "RIGHT") rightEdge -= 19;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    const metaMaxW = Math.max(62, rightEdge - leftX - 46);
    const metaLines = [
      data.sellerTagline || "",
      data.isGstActive
        ? `GSTIN: ${data.sellerGstin || "Active"}${data.sellerPan ? ` | PAN: ${data.sellerPan}` : ""}`
        : "",
      [data.sellerPhone ? `Ph: ${data.sellerPhone}` : "", data.sellerEmail || ""].filter(Boolean).join(" | "),
      fullSellerAddress || (sellerAddressMissing ? RULE_46_MISSING_MSG : ""),
    ].filter(Boolean);
    const wrappedMeta = doc.splitTextToSize(metaLines.join("\n"), metaMaxW) as string[];
    const bannerH = Math.max(
      topLeftQrs.length || topRightQrs.length ? 38 : 34,
      17 + wrappedMeta.length * 3.6 + 5,
      data.partyBillNo ? 35 : 33
    );

    doc.setFillColor(accent[0], accent[1], accent[2]);
    doc.rect(0, 0, pageWidth, bannerH, "F");
    // subtle accent bottom trim
    doc.setFillColor(dark[0], dark[1], dark[2]);
    doc.rect(0, bannerH - 1.3, pageWidth, 1.3, "F");

    if (topLeftQrs.length > 0) {
      drawQrCard(doc, topLeftQrs[0], margin, 4.5, topQrSizeMm, accent);
    } else if (hasLogo && logoPos === "LEFT") {
      drawHeaderLogo(margin, 8, Math.min(logoMm, 17));
    }
    if (hasLogo && logoPos === "CENTER") drawHeaderLogo(pageWidth / 2 - 8, 4, 15);

    if (topRightQrs.length > 0) {
      const cardW = topQrSizeMm + 7.2;
      drawQrCard(doc, topRightQrs[0], pageWidth - margin - cardW, 4.5, topQrSizeMm, accent);
    } else if (hasLogo && logoPos === "RIGHT") {
      drawHeaderLogo(pageWidth - margin - 16, 8, 16);
    }

    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14.5);
    doc.text((data.sellerName || "Business Enterprise").slice(0, 52), leftX, 11.5);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.text(wrappedMeta, leftX, 17, { lineHeightFactor: 1.35 });

    doc.setFont("helvetica", "bold");
    doc.setFontSize(12.5);
    doc.text(data.docTitle.toUpperCase(), rightEdge, 11.5, { align: "right" });
    if (copyBadge) {
      doc.setFontSize(6.2);
      doc.setFont("helvetica", "normal");
      doc.text(copyBadge, rightEdge, 15.8, { align: "right" });
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.2);
    doc.text(`No: ${data.invoiceNumber}`, rightEdge, 21, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.6);
    doc.text(`Date: ${fmtInvDate} | Due: ${fmtDueDate}`, rightEdge, 25.8, { align: "right" });
    if (data.partyBillNo) {
      doc.text(`Party Bill: ${data.partyBillNo}`, rightEdge, 30.2, { align: "right" });
    }
    if (data.isGstActive) {
      doc.setFontSize(6.5);
      doc.text(`Reverse Charge: ${data.isRcm ? "YES" : "NO"}`, rightEdge, data.partyBillNo ? 34.1 : 30.2, { align: "right" });
    }
    cursorY = bannerH + 5;
  } else if (tpl.layoutStyle === "mybillbook_ornate") {
    // === CLASSIC ORNATE EXECUTIVE FRAME LAYOUT ===
    let leftX = margin;
    if (topLeftQrs.length > 0) {
      drawQrCard(doc, topLeftQrs[0], margin, 10.5, topQrSizeMm, accent);
      leftX += topQrSizeMm + 8.5;
    } else if (hasLogo && logoPos !== "RIGHT") {
      drawHeaderLogo(margin, 11, Math.min(logoMm, 23));
      leftX += Math.min(logoMm, 23) + 4.5;
    }

    let rightEdge = pageWidth - margin;
    if (topRightQrs.length > 0) {
      const cardW = topQrSizeMm + 7.2;
      drawQrCard(doc, topRightQrs[0], rightEdge - cardW, 10.5, topQrSizeMm, accent);
      rightEdge -= cardW + 3;
    } else if (hasLogo && logoPos === "RIGHT") {
      drawHeaderLogo(rightEdge - 21, 11, 21);
      rightEdge -= 25;
    }

    doc.setTextColor(dark[0], dark[1], dark[2]);
    doc.setFont("times", "bold");
    doc.setFontSize(17);
    doc.text((data.sellerName || "Business Enterprise").slice(0, 38), leftX, 17);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    let sy = 21.5;
    if (data.sellerTagline) {
      doc.text(data.sellerTagline.slice(0, 68), leftX, sy);
      sy += 3.8;
    }
    const taxLine = [
      data.isGstActive && data.sellerPan ? `PAN: ${data.sellerPan}` : "",
      data.isGstActive ? `GSTIN: ${data.sellerGstin || "Active"}` : "",
    ]
      .filter(Boolean)
      .join("   ");
    if (taxLine) {
      doc.setFont("helvetica", "bold");
      doc.setTextColor(15, 23, 42);
      doc.text(taxLine, leftX, sy);
      sy += 3.8;
    }
    doc.setFont("helvetica", "normal");
    doc.setTextColor(71, 85, 105);
    if (data.sellerPhone || data.sellerEmail) {
      doc.text(
        [data.sellerPhone ? `Ph: ${data.sellerPhone}` : "", data.sellerEmail || ""].filter(Boolean).join("   "),
        leftX,
        sy
      );
      sy += 3.8;
    }
    if (fullSellerAddress) {
      const addrLines = doc.splitTextToSize(fullSellerAddress, Math.max(60, rightEdge - leftX - 44)) as string[];
      doc.text(addrLines.slice(0, 3), leftX, sy);
      sy += addrLines.slice(0, 3).length * 3.5;
    } else if (sellerAddressMissing) {
      doc.setFont("helvetica", "bold");
      doc.setTextColor(190, 18, 60);
      doc.text(RULE_46_MISSING_MSG, leftX, sy);
      doc.setFont("helvetica", "normal");
      doc.setTextColor(71, 85, 105);
      sy += 3.8;
    }

    // Top-right Title + Boxed Copy Badge
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11.5);
    doc.setTextColor(15, 23, 42);
    doc.text(data.docTitle.toUpperCase(), rightEdge, 15.5, { align: "right" });
    if (copyBadge) {
      doc.setFontSize(5.6);
      const bw = Math.min(44, doc.getTextWidth(copyBadge) + 6);
      doc.setDrawColor(148, 163, 184);
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(rightEdge - bw, 18, bw, 5.2, 0.8, 0.8, "FD");
      doc.setTextColor(51, 65, 85);
      doc.text(copyBadge.slice(0, 26), rightEdge - bw / 2, 21.5, { align: "center" });
    }

    cursorY = Math.max(sy + 3, 39);

    // Accent Horizontal Rule + Clean Meta Strip (Invoice No, Date, Due, E-Way Bill, Vehicle No)
    doc.setDrawColor(borderColor[0], borderColor[1], borderColor[2]);
    doc.setLineWidth(0.55);
    doc.line(margin, cursorY, pageWidth - margin, cursorY);
    cursorY += 4.5;

    const metaCols: Array<{ k: string; v: string }> = [
      { k: "Invoice No.", v: data.invoiceNumber },
      { k: "Invoice Date", v: fmtInvDate },
      { k: "Due Date", v: fmtDueDate },
    ];
    if (data.ewayBillNo) metaCols.push({ k: "E-Way Bill", v: data.ewayBillNo });
    if (data.vehicleNo) metaCols.push({ k: "Vehicle No.", v: data.vehicleNo });
    if (data.showReverseChargeLine) metaCols.push({ k: "Reverse Charge", v: data.isRcm ? "Yes" : "No" });
    const colW = contentWidth / metaCols.length;
    metaCols.forEach((m, i) => {
      const cx = margin + i * colW;
      doc.setFont("helvetica", "bold");
      doc.setFontSize(6.8);
      doc.setTextColor(71, 85, 105);
      doc.text(m.k, cx, cursorY);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8.2);
      doc.setTextColor(15, 23, 42);
      doc.text((m.v || "-").slice(0, 20), cx, cursorY + 4);
    });
    cursorY += 7;
    doc.setDrawColor(borderColor[0], borderColor[1], borderColor[2]);
    doc.setLineWidth(0.3);
    doc.line(margin, cursorY, pageWidth - margin, cursorY);
    cursorY += 3.5;
  } else if (tpl.layoutStyle === "billbook_grid") {
    // === TRADITIONAL INDIAN GST BILL BOOK GRID ===
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.4);
    const bbAddrText = fullSellerAddress || (sellerAddressMissing ? RULE_46_MISSING_MSG : "");
    const bbAddrLines = bbAddrText ? (doc.splitTextToSize(bbAddrText, contentWidth - 42) as string[]).slice(0, 3) : [];
    const bbBoxH = Math.max(26, 22 + (data.sellerTagline ? 4 : 0) + bbAddrLines.length * 3.4);

    doc.setDrawColor(borderColor[0], borderColor[1], borderColor[2]);
    doc.setLineWidth(0.35);
    doc.rect(margin - 1, 10, contentWidth + 2, bbBoxH);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(7);
    doc.setTextColor(15, 23, 42);
    doc.text(data.isGstActive ? `GSTIN: ${data.sellerGstin || "Active"}` : "BILL OF SUPPLY", margin + 1, 14);
    doc.text(data.docTitle.toUpperCase(), pageWidth / 2, 14, { align: "center" });
    doc.text(data.sellerPhone ? `Ph: ${data.sellerPhone}` : copyBadge.slice(0, 24), pageWidth - margin - 1, 14, { align: "right" });
    doc.line(margin - 1, 15.8, pageWidth - margin + 1, 15.8);

    if (hasLogo) drawHeaderLogo(margin + 1.5, 17.5, 16);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(16);
    doc.setTextColor(dark[0], dark[1], dark[2]);
    doc.text((data.sellerName || "Business Enterprise").slice(0, 44), pageWidth / 2, 23.2, { align: "center" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.4);
    doc.setTextColor(51, 65, 85);
    let bby = 27.6;
    if (data.sellerTagline) {
      doc.text(data.sellerTagline.slice(0, 76), pageWidth / 2, bby, { align: "center" });
      bby += 3.8;
    }
    if (bbAddrLines.length > 0) {
      if (sellerAddressMissing) {
        doc.setFont("helvetica", "bold");
        doc.setTextColor(190, 18, 60);
      }
      doc.text(bbAddrLines, pageWidth / 2, bby, { align: "center" });
      doc.setTextColor(51, 65, 85);
    }

    cursorY = 10 + bbBoxH;
    doc.setFillColor(soft[0], soft[1], soft[2]);
    doc.rect(margin - 1, cursorY, contentWidth + 2, 6.5, "FD");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.6);
    doc.setTextColor(15, 23, 42);
    doc.text(`Inv. No.: ${data.invoiceNumber}`, margin + 1, cursorY + 4.3);
    doc.text(`Reverse Charge (Y/N): ${data.isRcm ? "YES" : "NO"}`, pageWidth / 2, cursorY + 4.3, { align: "center" });
    doc.text(`Date: ${fmtInvDate}`, pageWidth - margin - 1, cursorY + 4.3, { align: "right" });
    cursorY += 8.5;
  } else if (tpl.layoutStyle === "sidebar_accent") {
    let leftX = margin;
    if (hasLogo && logoPos === "LEFT") leftX += Math.min(logoMm, 16) + 3.5;
    let rightEdge = pageWidth - margin;
    if (topRightQrs.length > 0) rightEdge -= topQrSizeMm + 7.2 + 3;
    else if (hasLogo && logoPos === "RIGHT") rightEdge -= 19;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    const sideMetaLines = doc.splitTextToSize(
      [
        data.isGstActive ? `GSTIN: ${data.sellerGstin || "Active"}` : "",
        [data.sellerPhone ? `Ph: ${data.sellerPhone}` : "", data.sellerEmail || ""].filter(Boolean).join(" | "),
        fullSellerAddress || (sellerAddressMissing ? RULE_46_MISSING_MSG : ""),
      ]
        .filter(Boolean)
        .join("\n"),
      Math.max(60, rightEdge - leftX - 46)
    ) as string[];
    const sideBannerH = Math.max(35, 17.5 + sideMetaLines.length * 3.35 + 4);

    doc.setFillColor(accent[0], accent[1], accent[2]);
    doc.rect(0, 0, 5.5, pageHeight, "F");
    doc.setFillColor(soft[0], soft[1], soft[2]);
    doc.rect(5.5, 0, pageWidth - 5.5, sideBannerH, "F");

    if (hasLogo && logoPos === "LEFT") {
      drawHeaderLogo(margin, 8, Math.min(logoMm, 16));
    }
    if (topRightQrs.length > 0) {
      const cardW = topQrSizeMm + 7.2;
      drawQrCard(doc, topRightQrs[0], pageWidth - margin - cardW, 4.5, topQrSizeMm, accent);
    } else if (hasLogo && logoPos === "RIGHT") {
      drawHeaderLogo(pageWidth - margin - 16, 8, 16);
    }

    doc.setTextColor(dark[0], dark[1], dark[2]);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(14.5);
    doc.text((data.sellerName || "Business Enterprise").slice(0, 52), leftX, 12.5);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(sellerAddressMissing ? 190 : 71, sellerAddressMissing ? 18 : 85, sellerAddressMissing ? 60 : 105);
    doc.text(sideMetaLines, leftX, 17.5);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12.5);
    doc.setTextColor(accent[0], accent[1], accent[2]);
    doc.text(data.docTitle.toUpperCase(), rightEdge, 12.5, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(30, 41, 59);
    doc.text(`No: ${data.invoiceNumber}`, rightEdge, 18.5, { align: "right" });
    doc.text(`Date: ${fmtInvDate} | Due: ${fmtDueDate}`, rightEdge, 23.5, { align: "right" });
    if (copyBadge) doc.text(copyBadge, rightEdge, 28, { align: "right" });
    cursorY = sideBannerH + 5;
  } else if (tpl.layoutStyle === "minimal_clean") {
    let leftX = margin;
    if (hasLogo && logoPos === "LEFT") {
      drawHeaderLogo(margin, 10, Math.min(logoMm, 16));
      leftX += Math.min(logoMm, 16) + 3.5;
    }
    let rightEdge = pageWidth - margin;
    if (topRightQrs.length > 0) {
      const cardW = topQrSizeMm + 7.2;
      drawQrCard(doc, topRightQrs[0], rightEdge - cardW, 9.5, topQrSizeMm, accent);
      rightEdge -= cardW + 3;
    }

    doc.setFont("helvetica", "bold");
    doc.setFontSize(15.5);
    doc.setTextColor(dark[0], dark[1], dark[2]);
    doc.text((data.sellerName || "Business Enterprise").slice(0, 52), leftX, 15);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(sellerAddressMissing ? 190 : 100, sellerAddressMissing ? 18 : 116, sellerAddressMissing ? 60 : 139);
    const minLines = doc.splitTextToSize(
      [
        [data.isGstActive ? `GSTIN: ${data.sellerGstin || "Active"}` : "", data.sellerPhone ? `Ph: ${data.sellerPhone}` : ""].filter(Boolean).join(" • "),
        fullSellerAddress || (sellerAddressMissing ? RULE_46_MISSING_MSG : ""),
      ]
        .filter(Boolean)
        .join("\n"),
      Math.max(65, rightEdge - leftX - 42)
    ) as string[];
    doc.text(minLines, leftX, 19.5);
    const minLineY = Math.max(32, 19.5 + minLines.length * 3.35 + 3);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.setTextColor(accent[0], accent[1], accent[2]);
    doc.text(data.docTitle.toUpperCase(), rightEdge, 14.5, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(51, 65, 85);
    doc.text(`#${data.invoiceNumber}  |  ${fmtInvDate}`, rightEdge, 20, { align: "right" });
    doc.text(`Due: ${fmtDueDate}`, rightEdge, 24.5, { align: "right" });
    doc.setDrawColor(accent[0], accent[1], accent[2]);
    doc.setLineWidth(0.6);
    doc.line(margin, minLineY, pageWidth - margin, minLineY);
    doc.setLineWidth(0.2);
    cursorY = minLineY + 5;
  } else {
    // Tally Boxed / Export Customs
    let leftX = margin + 1;
    if (hasLogo && logoPos === "LEFT") leftX += Math.min(logoMm, 17) + 3.5;
    let rightEdge = pageWidth - margin - 1;
    if (topRightQrs.length > 0) rightEdge -= topQrSizeMm + 7.2 + 3;

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    const tbLines = doc.splitTextToSize(
      [
        data.isGstActive ? `GSTIN: ${data.sellerGstin || "Active"}` : "",
        fullSellerAddress || (sellerAddressMissing ? RULE_46_MISSING_MSG : ""),
      ]
        .filter(Boolean)
        .join("\n"),
      Math.max(60, rightEdge - leftX - 42)
    ) as string[];
    const tbBoxH = Math.max(26, 11.5 + tbLines.length * 3.35 + 4);

    doc.setFillColor(soft[0], soft[1], soft[2]);
    doc.rect(margin - 1, 10, contentWidth + 2, tbBoxH, "F");
    doc.setDrawColor(accent[0], accent[1], accent[2]);
    doc.line(margin - 1, 10 + tbBoxH, pageWidth - margin + 1, 10 + tbBoxH);

    if (hasLogo && logoPos === "LEFT") {
      drawHeaderLogo(margin + 1, 12.5, Math.min(logoMm, 17));
    }
    if (topRightQrs.length > 0) {
      const cardW = topQrSizeMm + 7.2;
      drawQrCard(doc, topRightQrs[0], pageWidth - margin - 1 - cardW, 10.5, topQrSizeMm, accent);
    }

    doc.setTextColor(dark[0], dark[1], dark[2]);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13.5);
    doc.text((data.sellerName || "Business Enterprise").slice(0, 50), leftX, 16.5);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(sellerAddressMissing ? 190 : 51, sellerAddressMissing ? 18 : 65, sellerAddressMissing ? 60 : 85);
    doc.text(tbLines, leftX, 21.5);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11.5);
    doc.setTextColor(accent[0], accent[1], accent[2]);
    doc.text(data.docTitle.toUpperCase(), rightEdge, 16, { align: "right" });
    doc.setFontSize(8.2);
    doc.setTextColor(15, 23, 42);
    doc.text(`Voucher No: ${data.invoiceNumber}`, rightEdge, 21.5, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.text(`Date: ${fmtInvDate} | Due: ${fmtDueDate}`, rightEdge, 26.5, { align: "right" });
    if (copyBadge) doc.text(copyBadge, rightEdge, 31.5, { align: "right" });
    cursorY = 10 + tbBoxH + 4;
  }

  // ==================== PARTY INFO CARDS (Bill To / Ship To / Optional Dispatch From) ====================
  const hasDispatchCard = Boolean(
    data.dispatchFromName?.trim() ||
      data.dispatchFromAddress?.trim() ||
      data.dispatchFromGstin?.trim()
  );
  const cardGap = 3.5;
  const cardWidth = hasDispatchCard
    ? (contentWidth - cardGap * 2) / 3
    : (contentWidth - cardGap) / 2;
  const rightCardX = margin + cardWidth + cardGap;
  const thirdCardX = margin + (cardWidth + cardGap) * 2;
  const spMatch = (data.notes || "").match(/\[Service Period:\s*(\d{4}-\d{2}-\d{2})\s+to\s+(\d{4}-\d{2}-\d{2})\]/i);
  const servicePeriodText =
    data.serviceFromDate && data.serviceToDate
      ? `${formatDateDdMmYy(data.serviceFromDate)} to ${formatDateDdMmYy(data.serviceToDate)}`
      : spMatch
        ? `${formatDateDdMmYy(spMatch[1])} to ${formatDateDdMmYy(spMatch[2])}`
        : "";
  const billAddrFormatted = formatSimpleAddress(data.partyAddress, data.partyState, data.partyPincode);
  const billMetaRaw = [
    billAddrFormatted,
    data.isGstActive
      ? `GSTIN: ${data.partyGstin || "Unregistered"}${data.partyPan ? ` | PAN: ${data.partyPan}` : ""}`
      : "",
    data.isGstActive ? `Place of Supply: ${data.placeOfSupply}` : "",
    data.referenceNo ? `PO / Ref No: ${data.referenceNo}` : "",
    servicePeriodText ? `Service Period: ${servicePeriodText}` : "",
    data.isGstActive ? `Reverse Charge (Y/N): ${data.isRcm ? "YES" : "NO"}` : "",
    [data.partyPhone ? `Ph: ${data.partyPhone}` : "", data.partyEmail || ""].filter(Boolean).join(" | "),
    ...(data.billCustomFields || []).filter((f) => f.label.trim() && f.value.trim()).map((f) => `${f.label}: ${f.value}`),
  ].filter(Boolean);
  const billMetaLines = doc.splitTextToSize(billMetaRaw.join("\n"), cardWidth - 5);

  const shipAddrFormatted = formatSimpleAddress(
    data.shipToAddress || data.partyAddress,
    data.shipToState || data.partyState,
    data.shipToPincode || data.partyPincode
  );
  const shipMetaRaw = [
    shipAddrFormatted,
    data.shipToPhone ? `Ph: ${data.shipToPhone}` : "",
    data.isGstActive && data.shipToGstin ? `Ship GSTIN: ${data.shipToGstin}` : "",
    [
      data.vehicleNo ? `Veh: ${data.vehicleNo}` : "",
      data.driverMobile ? `Driver: ${data.driverMobile}` : "",
      data.ewayBillNo ? `EWB: ${data.ewayBillNo}` : "",
    ]
      .filter(Boolean)
      .join(" | "),
    data.irnNo ? `IRN: ${data.irnNo.slice(0, 32)}...` : "",
  ].filter(Boolean);
  const shipMetaLines = doc.splitTextToSize(shipMetaRaw.join("\n"), cardWidth - 5);

  const dispatchAddrFormatted = hasDispatchCard
    ? formatSimpleAddress(data.dispatchFromAddress, data.dispatchFromState, data.dispatchFromPincode)
    : "";
  const dispatchMetaRaw = hasDispatchCard
    ? [
        dispatchAddrFormatted,
        data.dispatchFromPhone ? `Ph: ${data.dispatchFromPhone}` : "",
        data.isGstActive && data.dispatchFromGstin ? `GSTIN: ${data.dispatchFromGstin}` : "",
      ].filter(Boolean)
    : [];
  const dispatchMetaLines = hasDispatchCard
    ? doc.splitTextToSize(dispatchMetaRaw.join("\n"), cardWidth - 5)
    : [];

  const maxCardLines = Math.max(billMetaLines.length, shipMetaLines.length, dispatchMetaLines.length, 3);
  const cardHeight = Math.max(29, 15 + maxCardLines * 3.4);

  if (tpl.layoutStyle === "mybillbook_ornate") {
    doc.setDrawColor(accent[0], accent[1], accent[2]);
    doc.setLineWidth(0.5);
    if (hasDispatchCard) {
      doc.line(rightCardX - cardGap / 2, cursorY + 1, rightCardX - cardGap / 2, cursorY + cardHeight - 2);
      doc.line(thirdCardX - cardGap / 2, cursorY + 1, thirdCardX - cardGap / 2, cursorY + cardHeight - 2);
    } else {
      doc.line(pageWidth / 2, cursorY + 1, pageWidth / 2, cursorY + cardHeight - 2);
    }
    doc.setLineWidth(0.2);
  } else {
    doc.setDrawColor(203, 213, 225);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(margin, cursorY, cardWidth, cardHeight, 1.2, 1.2, "FD");
    doc.roundedRect(rightCardX, cursorY, cardWidth, cardHeight, 1.2, 1.2, "FD");
    if (hasDispatchCard) {
      doc.roundedRect(thirdCardX, cursorY, cardWidth, cardHeight, 1.2, 1.2, "FD");
    }
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.1);
  doc.setTextColor(accent[0], accent[1], accent[2]);
  doc.text("Bill To", margin + 2.2, cursorY + 4.5);
  doc.text("Ship To", rightCardX + 2.2, cursorY + 4.5);
  if (hasDispatchCard) {
    doc.text("Dispatch From", thirdCardX + 2.2, cursorY + 4.5);
  }

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(hasDispatchCard ? 8.2 : 9.2);
  doc.text((data.partyName || "Cash / Walk-in Party").slice(0, hasDispatchCard ? 28 : 42), margin + 2.2, cursorY + 9.2);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(hasDispatchCard ? 6.9 : 7.4);
  doc.text(billMetaLines, margin + 2.2, cursorY + 13.4);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(hasDispatchCard ? 8.0 : 8.8);
  doc.text((data.shipToName || data.partyName || "Same as Buyer").slice(0, hasDispatchCard ? 28 : 40), rightCardX + 2.2, cursorY + 9.2);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(hasDispatchCard ? 6.9 : 7.4);
  doc.text(shipMetaLines, rightCardX + 2.2, cursorY + 13.4);

  if (hasDispatchCard) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.0);
    doc.text((data.dispatchFromName || data.sellerName).slice(0, 28), thirdCardX + 2.2, cursorY + 9.2);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.9);
    doc.text(dispatchMetaLines, thirdCardX + 2.2, cursorY + 13.4);
  }

  cursorY += cardHeight + 3;

  // ==================== ITEMIZED TABLE ====================
  const totalQty = data.items.reduce((s, it) => s + Number(it.qty || 0), 0);
  const totalItemTax = data.items.reduce((s, it) => s + Number(it.taxAmt || 0), 0);
  const totalItemAmt = data.items.reduce((s, it) => s + Number(it.total || 0), 0);
  const addTaxSigned = data.additionalLedgers.reduce(
    (s, add) => s + (add.kind === "DISCOUNT" ? -1 : 1) * (data.isGstActive && add.gstPct > 0 ? Number(add.taxAmt || 0) : 0),
    0
  );
  const addAmtSigned = data.additionalLedgers.reduce(
    (s, add) => {
      const effTax = data.isGstActive && add.gstPct > 0 ? Number(add.taxAmt || 0) : 0;
      return s + (add.kind === "DISCOUNT" ? -1 : 1) * (Number(add.amount || 0) + effTax);
    },
    0
  );
  const tableFootTax = totalItemTax + addTaxSigned;
  const tableFootAmt = totalItemAmt + addAmtSigned;

  const cleanPdfUnit = (u: string | undefined) =>
    String(u ?? "").replace(/[\u0000-\u001F\u007F]+/g, "").replace(/\bnot applicable\b/gi, "").trim();
  const tableRows = data.items.map((it, idx) => [
    String(idx + 1),
    String(it.name ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, ""),
    data.isGstActive ? it.hsnCode || "-" : "-",
    `${it.qty} ${cleanPdfUnit(it.unit)}`.trim(),
    `${fmt(it.rate)}`,
    data.isGstActive ? `${fmt(it.taxAmt)}\n(${it.gstPct}%)` : "0%",
    `${fmt(it.total)}`,
  ]);

  for (const add of data.additionalLedgers) {
    const sign = add.kind === "DISCOUNT" ? "-" : "+";
    tableRows.push([
      "-",
      `${add.name} (${add.kind === "DISCOUNT" ? "Discount" : "Charge"})`,
      "-",
      "1",
      `${sign}${fmt(add.amount)}`,
      data.isGstActive && add.gstPct > 0 ? `${fmt(add.taxAmt)}\n(${add.gstPct}%)` : "-",
      `${sign}${fmt(add.amount + add.taxAmt)}`,
    ]);
  }

  const useSoftHead = tpl.layoutStyle === "mybillbook_ornate" || tpl.layoutStyle === "billbook_grid";
  autoTable(doc, {
    startY: cursorY,
    head: [["No", "Items / Description", "HSN", "Qty.", "Rate", "Tax", `Total (${cur})`]],
    body: tableRows,
    foot: [[
      "",
      "SUBTOTAL",
      "",
      `${Number(totalQty.toFixed(2))}`,
      "",
      `${cur}${fmt(tableFootTax)}`,
      `${cur}${fmt(tableFootAmt)}`,
    ]],
    theme: tpl.layoutStyle === "minimal_clean" ? "plain" : tpl.layoutStyle === "billbook_grid" ? "grid" : "striped",
    headStyles: {
      fillColor: useSoftHead ? soft : accent,
      textColor: useSoftHead ? dark : [255, 255, 255],
      fontStyle: "bold",
      fontSize: 7.6,
      cellPadding: 2.2,
    },
    footStyles: {
      fillColor: soft,
      textColor: dark,
      fontStyle: "bold",
      fontSize: 7.6,
      cellPadding: 2.1,
    },
    alternateRowStyles: {
      fillColor: [250, 251, 253],
    },
    bodyStyles: {
      fontSize: 7.6,
      textColor: [30, 41, 59],
      cellPadding: 2.1,
      valign: "top",
    },
    columnStyles: {
      0: { halign: "center", cellWidth: 9 },
      1: { halign: "left", cellWidth: 66 },
      2: { halign: "center", cellWidth: 19 },
      3: { halign: "right", cellWidth: 21 },
      4: { halign: "right", cellWidth: 22 },
      5: { halign: "right", cellWidth: 22 },
      6: { halign: "right", cellWidth: 26, fontStyle: "bold" },
    },
    margin: { left: margin, right: margin },
  });

  let nextY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120) + 4;

  // ==================== HSN SUMMARY ====================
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
      headStyles: { fillColor: soft, textColor: dark, fontStyle: "bold", fontSize: 6.9, cellPadding: 1.4 },
      bodyStyles: { fontSize: 6.9, textColor: [51, 65, 85], cellPadding: 1.3 },
      columnStyles: {
        0: { halign: "left" },
        1: { halign: "right" },
        2: { halign: "center" },
        3: { halign: "right" },
        4: { halign: "right", fontStyle: "bold" },
      },
      margin: { left: margin, right: margin },
    });
    nextY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? nextY) + 4;
  }

  // Page break safety guard (totals + bank/words + balance lines + optional 4-QR strip + signature box)
  const footerQrs = [...footerLeftQrs, ...footerCenterQrs, ...footerRightQrs];
  const needFooterQrH = footerQrs.length > 0 ? qrSizeMm + 14 : 0;
  if (nextY + 72 + needFooterQrH > pageHeight - 10) {
    doc.addPage();
    drawPageBackgroundAndBorder(doc, pageWidth, pageHeight, data, accent, soft, borderColor, bgTheme, borderStyle);
    nextY = 16;
  }

  // ==================== BANK DETAILS / AMOUNT WORDS / TOTALS ====================
  const leftW = 98;
  const rightW = contentWidth - leftW - 4;
  const rightX = margin + leftW + 4;
  const bankLines = data.showBankDetails !== false ? buildBankLines(data) : [];

  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.5);
  doc.setTextColor(15, 23, 42);
  let ly = nextY + 3;
  if (bankLines.length > 0) {
    doc.text("Bank Details", margin, ly);
    ly += 4;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.2);
    doc.setTextColor(51, 65, 85);
    doc.text(bankLines.slice(0, 5), margin, ly);
    ly += Math.min(bankLines.length, 5) * 3.4 + 2;
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(accent[0], accent[1], accent[2]);
  doc.text("Total Amount (in words)", margin, ly + 1);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.4);
  doc.setTextColor(15, 23, 42);
  const wordLines = doc.splitTextToSize(data.amountInWords, leftW - 2);
  doc.text(wordLines.slice(0, 2), margin, ly + 5);

  if (data.notes) {
    doc.setFontSize(6.8);
    doc.setTextColor(71, 85, 105);
    doc.text(doc.splitTextToSize(`Note: ${data.notes}`, leftW - 2).slice(0, 2), margin, ly + 12.5);
  }

  let ry = nextY + 3;
  const drawTotalRow = (label: string, val: string, bold = false, shaded = false) => {
    if (shaded) {
      doc.setFillColor(soft[0], soft[1], soft[2]);
      doc.rect(rightX, ry - 3.6, rightW, 5.5, "F");
    }
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setFontSize(bold ? 9 : 7.6);
    doc.setTextColor(bold ? dark[0] : 51, bold ? dark[1] : 65, bold ? dark[2] : 85);
    doc.text(label, rightX + 2, ry);
    doc.text(val, pageWidth - margin - 2, ry, { align: "right" });
    ry += bold ? 6 : 4.4;
  };

  drawTotalRow("Taxable Amount", `${cur}${fmt(data.subtotal)}`);
  if (data.isGstActive) {
    if (data.isInterState) {
      drawTotalRow("IGST", `${cur}${fmt(data.igstTotal)}`);
    } else {
      drawTotalRow("CGST", `${cur}${fmt(data.cgstTotal)}`);
      drawTotalRow("SGST", `${cur}${fmt(data.sgstTotal)}`);
    }
    if ((data.cessTotal ?? 0) > 0) {
      drawTotalRow("CESS", `${cur}${fmt(data.cessTotal ?? 0)}`);
    }
  }
  if (Math.abs(data.roundOff) > 0.001) {
    drawTotalRow("Round Off", `${data.roundOff < 0 ? "-" : ""}${cur}${Math.abs(data.roundOff).toFixed(2)}`);
  }
  drawTotalRow("Total Amount", `${cur}${fmt(data.grandTotal)}`, true, true);
  if (data.showBalanceLines) {
    const rec = Number(data.receivedAmount ?? 0);
    const prev = Number(data.previousBalance ?? 0);
    drawTotalRow("Received Amount", `${cur}${fmt(rec)}`);
    drawTotalRow("Previous Balance", `${cur}${fmt(prev)}`);
    drawTotalRow("Current Balance", `${cur}${fmt(prev + data.grandTotal - rec)}`, true);
  }

  let sectionBottom = Math.max(ly + 16, ry + 2);

  // ==================== 4-QR CODE SUITE + SIGNATURE ROW ====================
  if (footerQrs.length > 0) {
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, sectionBottom, pageWidth - margin, sectionBottom);
    sectionBottom += 3;

    const qrRowY = sectionBottom;
    // Left cluster
    let fx = margin;
    for (const qr of footerLeftQrs) {
      const sz = drawQrCard(doc, qr, fx, qrRowY, qrSizeMm, accent);
      fx += sz.width + 2.5;
    }
    // Center cluster
    const centerCardW = qrSizeMm + 7.2;
    const centerStartX = pageWidth / 2 - (footerCenterQrs.length * (centerCardW + 2.5)) / 2;
    let cx = Math.max(fx + 2, centerStartX);
    for (const qr of footerCenterQrs) {
      const sz = drawQrCard(doc, qr, cx, qrRowY, qrSizeMm, accent);
      cx += sz.width + 2.5;
    }
    // Right cluster (aligned right)
    let rx = pageWidth - margin;
    for (let i = footerRightQrs.length - 1; i >= 0; i--) {
      const qr = footerRightQrs[i];
      const cw = qrSizeMm + 7.2;
      rx -= cw;
      drawQrCard(doc, qr, rx, qrRowY, qrSizeMm, accent);
      rx -= 2.5;
    }

    sectionBottom = qrRowY + qrSizeMm + 14;
  }

  // ==================== TERMS & AUTHORIZED SIGNATORY BOX ====================
  if (sectionBottom + 24 > pageHeight - 8) {
    doc.addPage();
    drawPageBackgroundAndBorder(doc, pageWidth, pageHeight, data, accent, soft, borderColor, bgTheme, borderStyle);
    sectionBottom = 16;
  }
  const sigY = Math.min(Math.max(sectionBottom + 2, 248), pageHeight - 31);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.6);
  doc.setTextColor(71, 85, 105);
  const termsText = data.footerDeclaration || data.terms || "Subject to local jurisdiction. Goods once sold will not be taken back.";
  doc.text(doc.splitTextToSize(termsText, 108).slice(0, 3), margin, sigY + 6);
  if (data.publicShareId) {
    doc.setFont("helvetica", "bold");
    doc.setTextColor(accent[0], accent[1], accent[2]);
    doc.text(`Smart Invoice ID: ${data.publicShareId}`, margin, sigY + 17);
  }
  if (tpl.layoutStyle === "billbook_grid") {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.2);
    doc.setTextColor(51, 65, 85);
    doc.text("White-Original   •   Yellow-Duplicate   •   Pink-Triplicate", margin, sigY + 21);
  }

  if (data.showSignature !== false) {
    const sigBoxW = 62;
    const sigBoxX = pageWidth - margin - sigBoxW;
    doc.setDrawColor(borderColor[0], borderColor[1], borderColor[2]);
    doc.setLineWidth(0.3);
    doc.roundedRect(sigBoxX, sigY, sigBoxW, 20, 2, 2, "S");
    if (data.signatureDataUrl?.startsWith("data:image/")) {
      try {
        doc.addImage(
          data.signatureDataUrl,
          inferImageFormat(data.signatureDataUrl),
          sigBoxX + 15,
          sigY + 1.5,
          32,
          10.5
        );
      } catch {
        // ignore invalid signature image
      }
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.8);
    doc.setTextColor(15, 23, 42);
    doc.text("Authorized Signatory", sigBoxX + sigBoxW / 2, sigY + 14.8, { align: "center" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.4);
    doc.setTextColor(71, 85, 105);
    doc.text(`For ${data.sellerName}`.slice(0, 36), sigBoxX + sigBoxW / 2, sigY + 18.2, { align: "center" });
  }

  const safeNum = (data.invoiceNumber || "INVOICE").replace(/[^a-zA-Z0-9_-]/g, "_");
  doc.save(`${safeNum}.pdf`);
}

function generateTallyPrimePdf(
  data: PdfInvoiceData,
  tpl: InvoiceTemplateSpec,
  qrs: ResolvedQrItem[],
  universalPayload: string
) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const accent = data.accentHex ? hexToRgbTuple(data.accentHex, tpl.accentRgb) : tpl.accentRgb;
  const dark = data.darkHex ? hexToRgbTuple(data.darkHex, tpl.darkRgb) : tpl.darkRgb;
  const soft = data.softBgHex ? hexToRgbTuple(data.softBgHex, tpl.softBgRgb) : tpl.softBgRgb;
  const borderColor = data.borderColorHex
    ? hexToRgbTuple(data.borderColorHex, accent)
    : tpl.defaultBorderHex
      ? hexToRgbTuple(tpl.defaultBorderHex, accent)
      : accent;
  const cur = pdfCurPrefix(data);
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 9;
  const contentWidth = pageWidth - margin * 2;
  const midX = margin + contentWidth * 0.5;
  const rightQuarterX = midX + contentWidth * 0.25;
  const fmt = (n: number) =>
    Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cleanUnit = (u: string | undefined) =>
    String(u ?? "").replace(/[\u0000-\u001F\u007F]+/g, "").replace(/\bnot applicable\b/gi, "").trim();

  try {
    doc.setProperties({
      title: `${data.docTitle} ${data.invoiceNumber}`,
      subject: data.publicShareId ? `Invoice NanoID: ${data.publicShareId}` : data.sellerName,
      author: data.sellerName,
      keywords: universalPayload,
      creator: "EasyAccount Cloud ERP — Tally Prime Grid",
    });
  } catch {
    // ignore metadata errors
  }

  // Optional subtle page tint / border
  if (data.pageBgHex && /^#?[0-9a-fA-F]{6}$/.test(data.pageBgHex.trim())) {
    const bg = hexToRgbTuple(data.pageBgHex, [255, 255, 255]);
    doc.setFillColor(bg[0], bg[1], bg[2]);
    doc.rect(0, 0, pageWidth, pageHeight, "F");
  }

  let y = 9;
  // Title Band (Colourful Tally Header!)
  doc.setFillColor(accent[0], accent[1], accent[2]);
  doc.rect(margin, y, contentWidth, 8.5, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11.5);
  doc.text((data.docTitle || "Tax Invoice").toUpperCase(), pageWidth / 2, y + 5.7, { align: "center" });
  const copyBadge = (data.copyBadge ?? "").trim();
  if (copyBadge) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.2);
    doc.text(copyBadge.slice(0, 26), pageWidth - margin - 2, y + 5.5, { align: "right" });
  }
  if (data.irnNo?.trim()) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.8);
    doc.text("e-Invoice", margin + 2.5, y + 5.5);
  }
  y += 8.5;

  // Optional e-Invoice IRN / Ack strip (exact Tally Prime e-Invoice header!)
  if (data.irnNo?.trim()) {
    doc.setFillColor(soft[0], soft[1], soft[2]);
    doc.setDrawColor(borderColor[0], borderColor[1], borderColor[2]);
    doc.setLineWidth(0.25);
    doc.rect(margin, y, contentWidth, 10.5, "FD");
    doc.setTextColor(dark[0], dark[1], dark[2]);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.3);
    doc.text("IRN :", margin + 2, y + 3.8);
    doc.setFont("helvetica", "normal");
    doc.text(data.irnNo.trim(), margin + 12, y + 3.8);
    doc.setFont("helvetica", "bold");
    doc.text(`Ack No. : ${data.irnAckNo || "—"}`, margin + 2, y + 8);
    doc.text(`Ack Date : ${data.irnAckDate ? formatDateDdMmYy(data.irnAckDate) : "—"}`, margin + 62, y + 8);
    y += 10.5;
  }

  // Top 50/50 Boxed Grid: Left (Seller / Consignee / Buyer), Right (2x7 Tally Meta Grid)
  const gridStartY = y;
  const fullTallySellerAddr = formatFullSellerAddress(data);
  const tallySellerAddrMissing = Boolean(data.isGstActive && !fullTallySellerAddr);
  let sTextX = margin + 2.2;
  const hasTallyLogo = data.showLogo !== false && Boolean(data.logoDataUrl?.startsWith("data:image/"));
  if (hasTallyLogo) sTextX += 15;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.8);
  const sellerLines = doc.splitTextToSize(
    [
      fullTallySellerAddr || (tallySellerAddrMissing ? "ADDRESS MISSING — CGST Rule 46(a) Violation!" : ""),
      data.isGstActive ? `GSTIN/UIN: ${data.sellerGstin || "Active"}` : "",
      data.isGstActive
        ? `State Name : ${data.sellerState || "Delhi"}${data.sellerGstin && /^\d{2}/.test(data.sellerGstin) ? `, Code : ${data.sellerGstin.slice(0, 2)}` : ""}`
        : "",
      [data.sellerEmail ? `E-Mail : ${data.sellerEmail}` : "", data.sellerPhone ? `Ph: ${data.sellerPhone}` : ""].filter(Boolean).join(" | "),
    ].filter(Boolean).join("\n"),
    contentWidth * 0.5 - (sTextX - margin) - 3
  ) as string[];
  const sellerBoxH = Math.max(25, 10 + sellerLines.length * 3.15 + 2.5);
  const partyBoxH = 21.5;
  const rightCellH = (sellerBoxH + partyBoxH * 2) / 7;

  doc.setDrawColor(borderColor[0], borderColor[1], borderColor[2]);
  doc.setLineWidth(0.32);
  // Outer grid frame
  doc.rect(margin, gridStartY, contentWidth, sellerBoxH + partyBoxH * 2);
  // Vertical split 50/50
  doc.line(midX, gridStartY, midX, gridStartY + sellerBoxH + partyBoxH * 2);
  // Left horizontal splits
  doc.line(margin, gridStartY + sellerBoxH, midX, gridStartY + sellerBoxH);
  doc.line(margin, gridStartY + sellerBoxH + partyBoxH, midX, gridStartY + sellerBoxH + partyBoxH);

  // Seller Box (tinted subtly!)
  doc.setFillColor(soft[0], soft[1], soft[2]);
  doc.rect(margin + 0.15, gridStartY + 0.15, contentWidth * 0.5 - 0.3, sellerBoxH - 0.3, "F");
  if (hasTallyLogo && data.logoDataUrl) {
    try {
      doc.addImage(data.logoDataUrl, inferImageFormat(data.logoDataUrl), margin + 2, gridStartY + 2.5, 13, 13);
    } catch {
      // skip invalid logo
    }
  }
  doc.setTextColor(dark[0], dark[1], dark[2]);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.text((data.sellerName || "Business Enterprise").slice(0, 48), sTextX, gridStartY + 5);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.8);
  doc.setTextColor(tallySellerAddrMissing ? 190 : 30, tallySellerAddrMissing ? 18 : 41, tallySellerAddrMissing ? 60 : 59);
  doc.text(sellerLines, sTextX, gridStartY + 9);

  // Consignee (Ship to)
  const shipY = gridStartY + sellerBoxH;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(6.4);
  doc.setTextColor(accent[0], accent[1], accent[2]);
  doc.text("Consignee (Ship to)", margin + 2.2, shipY + 3.6);
  doc.setFontSize(8.2);
  doc.setTextColor(15, 23, 42);
  doc.text((data.shipToName || data.partyName || "—").slice(0, 44), margin + 2.2, shipY + 7.4);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.5);
  doc.setTextColor(51, 65, 85);
  doc.text(
    doc.splitTextToSize(
      [
        formatSimpleAddress(
          data.shipToAddress || data.partyAddress,
          data.shipToState || data.partyState,
          data.shipToPincode || data.partyPincode
        ),
        data.isGstActive ? `GSTIN/UIN : ${data.shipToGstin || data.partyGstin || "Unregistered"}` : "",
        data.isGstActive ? `State Name : ${data.shipToState || data.partyState || data.placeOfSupply}` : "",
      ].filter(Boolean).join("\n"),
      contentWidth * 0.5 - 4.4
    ).slice(0, 4),
    margin + 2.2,
    shipY + 11
  );

  // Buyer (Bill to)
  const billY = shipY + partyBoxH;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(6.4);
  doc.setTextColor(accent[0], accent[1], accent[2]);
  doc.text("Buyer (Bill to)", margin + 2.2, billY + 3.6);
  doc.setFontSize(8.2);
  doc.setTextColor(15, 23, 42);
  doc.text((data.partyName || "Cash / Walk-in Party").slice(0, 44), margin + 2.2, billY + 7.4);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.5);
  doc.setTextColor(51, 65, 85);
  doc.text(
    doc.splitTextToSize(
      [
        formatSimpleAddress(data.partyAddress, data.partyState, data.partyPincode),
        data.isGstActive ? `GSTIN/UIN : ${data.partyGstin || "Unregistered"}${data.partyPan ? ` | PAN: ${data.partyPan}` : ""}` : "",
        data.isGstActive ? `State Name : ${data.partyState || data.placeOfSupply}` : "",
      ].filter(Boolean).join("\n"),
      contentWidth * 0.5 - 4.4
    ).slice(0, 4),
    margin + 2.2,
    billY + 11
  );

  // Right 2x7 Tally Meta Grid
  const metaPairs: Array<[string, string, string, string]> = [
    ["Invoice No.", data.invoiceNumber, "Dated", formatDateDdMmYy(data.invoiceDate)],
    ["e-Way Bill No.", data.ewayBillNo || "", "Mode/Terms of Payment", data.dueDate ? `Due ${formatDateDdMmYy(data.dueDate)}` : ""],
    ["Reference No. & Date.", data.referenceNo || data.partyBillNo || "", "Other References", data.partyBillDate ? formatDateDdMmYy(data.partyBillDate) : ""],
    ["Buyer's Order No.", data.referenceNo || "", "Dated", data.partyBillDate ? formatDateDdMmYy(data.partyBillDate) : ""],
    ["Dispatch Doc No.", data.lrNo || "", "Delivery Note Date", data.ewayDate ? formatDateDdMmYy(data.ewayDate) : ""],
    ["Dispatched through", data.transporterName || "", "Destination", data.shipToState || data.placeOfSupply],
    ["Bill of Lading/LR-RR No.", data.lrNo || "", "Motor Vehicle No.", data.vehicleNo || ""],
  ];
  doc.setLineWidth(0.2);
  doc.line(rightQuarterX, gridStartY, rightQuarterX, gridStartY + rightCellH * metaPairs.length);
  metaPairs.forEach(([k1, v1, k2, v2], i) => {
    const ry = gridStartY + i * rightCellH;
    if (i > 0) doc.line(midX, ry, pageWidth - margin, ry);
    if (i === 0) {
      doc.setFillColor(soft[0], soft[1], soft[2]);
      doc.rect(midX + 0.15, ry + 0.15, contentWidth * 0.5 - 0.3, rightCellH - 0.3, "F");
    }
    doc.setFont("helvetica", "normal");
    doc.setFontSize(5.7);
    doc.setTextColor(71, 85, 105);
    doc.text(k1, midX + 1.8, ry + 3);
    doc.text(k2, rightQuarterX + 1.8, ry + 3);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.1);
    doc.setTextColor(15, 23, 42);
    doc.text((v1 || "—").slice(0, 22), midX + 1.8, ry + 6.9);
    doc.text((v2 || "—").slice(0, 20), rightQuarterX + 1.8, ry + 6.9);
  });

  y = gridStartY + sellerBoxH + partyBoxH * 2 + 1.5;

  // Authentic Tally Item Table: Sl No. | Description of Goods | HSN/SAC | Quantity | Rate | per | Amount
  const totalQty = data.items.reduce((s, it) => s + Number(it.qty || 0), 0);
  const itemRows: string[][] = data.items.map((it, idx) => [
    String(idx + 1),
    String(it.name ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, ""),
    data.isGstActive ? it.hsnCode || "—" : "—",
    `${Number(it.qty || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${cleanUnit(it.unit)}`.trim(),
    fmt(it.rate),
    cleanUnit(it.unit) || "—",
    fmt(it.taxable || it.total),
  ]);
  for (const add of data.additionalLedgers) {
    const sign = add.kind === "DISCOUNT" ? "(-)" : "";
    itemRows.push(["", add.name, "", "", "", "", `${sign}${fmt(add.amount)}`]);
  }
  if (data.isGstActive) {
    if (data.isInterState && data.igstTotal > 0) {
      itemRows.push(["", "OUTPUT IGST", "", "", "", "", fmt(data.igstTotal)]);
    } else {
      if (data.cgstTotal > 0) itemRows.push(["", "OUTPUT CGST", "", "", "", "", fmt(data.cgstTotal)]);
      if (data.sgstTotal > 0) itemRows.push(["", "OUTPUT SGST", "", "", "", "", fmt(data.sgstTotal)]);
    }
    if ((data.cessTotal ?? 0) > 0) {
      itemRows.push(["", "COMPENSATION CESS", "", "", "", "", fmt(data.cessTotal ?? 0)]);
    }
  }
  if (Math.abs(data.roundOff) > 0.001) {
    itemRows.push(["", "ROUND OFF", "", "", "", "", `${data.roundOff < 0 ? "(-)" : ""}${fmt(Math.abs(data.roundOff))}`]);
  }

  autoTable(doc, {
    startY: y,
    head: [["Sl\nNo.", "Description of Goods", "HSN/SAC", "Quantity", "Rate", "per", `Amount (${cur})`]],
    body: itemRows,
    foot: [["", "Total", "", `${totalQty.toLocaleString("en-IN", { maximumFractionDigits: 3 })}`, "", "", `${cur} ${fmt(data.grandTotal)}`]],
    theme: "grid",
    headStyles: {
      fillColor: accent,
      textColor: [255, 255, 255],
      fontStyle: "bold",
      fontSize: 7.2,
      lineColor: borderColor,
      lineWidth: 0.25,
      halign: "center",
      cellPadding: 1.8,
    },
    footStyles: {
      fillColor: soft,
      textColor: dark,
      fontStyle: "bold",
      fontSize: 8,
      lineColor: borderColor,
      lineWidth: 0.3,
      cellPadding: 2,
    },
    bodyStyles: {
      fontSize: 7.3,
      textColor: [15, 23, 42],
      lineColor: borderColor,
      lineWidth: 0.18,
      cellPadding: 1.7,
    },
    columnStyles: {
      0: { halign: "center", cellWidth: 9 },
      1: { halign: "left", cellWidth: 74 },
      2: { halign: "center", cellWidth: 20 },
      3: { halign: "right", cellWidth: 25 },
      4: { halign: "right", cellWidth: 21 },
      5: { halign: "center", cellWidth: 12 },
      6: { halign: "right", cellWidth: 31, fontStyle: "bold" },
    },
    margin: { left: margin, right: margin },
  });

  y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 140) + 1.5;

  // Amount Chargeable (in words) + E. & O.E
  doc.setDrawColor(borderColor[0], borderColor[1], borderColor[2]);
  doc.setLineWidth(0.25);
  doc.rect(margin, y, contentWidth, 11.5);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.2);
  doc.setTextColor(71, 85, 105);
  doc.text("Amount Chargeable (in words)", margin + 2, y + 3.6);
  doc.setFont("helvetica", "italic");
  doc.text("E. & O.E", pageWidth - margin - 2, y + 3.6, { align: "right" });
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.6);
  doc.setTextColor(dark[0], dark[1], dark[2]);
  doc.text(doc.splitTextToSize(data.amountInWords, contentWidth - 4).slice(0, 2), margin + 2, y + 7.8);
  y += 12.8;

  // Full Tally HSN/SAC Tax Breakdown Table
  if (data.isGstActive && data.items.length > 0 && data.showHsnSummary !== false) {
    const hsnMap = new Map<string, { hsn: string; taxable: number; rate: number; tax: number }>();
    for (const it of data.items) {
      const k = `${it.hsnCode || "NA"}_${it.gstPct}`;
      const ex = hsnMap.get(k) ?? { hsn: it.hsnCode || "NA", taxable: 0, rate: it.gstPct, tax: 0 };
      ex.taxable += Number(it.taxable || 0);
      ex.tax += Number(it.taxAmt || 0);
      hsnMap.set(k, ex);
    }
    const vals = Array.from(hsnMap.values());
    const totTaxable = vals.reduce((s, h) => s + h.taxable, 0);
    const totTax = vals.reduce((s, h) => s + h.tax, 0);

    const hsnHead = data.isInterState
      ? [["HSN/SAC", "Taxable Value", "IGST Rate", "IGST Amount", "Total Tax Amount"]]
      : [["HSN/SAC", "Taxable Value", "CGST Rate", "CGST Amt", "SGST Rate", "SGST Amt", "Total Tax Amount"]];
    const hsnBody = vals.map((h) =>
      data.isInterState
        ? [h.hsn, fmt(h.taxable), `${h.rate}%`, fmt(h.tax), fmt(h.tax)]
        : [h.hsn, fmt(h.taxable), `${h.rate / 2}%`, fmt(h.tax / 2), `${h.rate / 2}%`, fmt(h.tax / 2), fmt(h.tax)]
    );
    const hsnFoot = data.isInterState
      ? [["Total", fmt(totTaxable), "", fmt(totTax), fmt(totTax)]]
      : [["Total", fmt(totTaxable), "", fmt(totTax / 2), "", fmt(totTax / 2), fmt(totTax)]];

    autoTable(doc, {
      startY: y,
      head: hsnHead,
      body: hsnBody,
      foot: hsnFoot,
      theme: "grid",
      headStyles: { fillColor: soft, textColor: dark, fontStyle: "bold", fontSize: 6.4, lineColor: borderColor, lineWidth: 0.2, cellPadding: 1.3 },
      bodyStyles: { fontSize: 6.5, textColor: [30, 41, 59], lineColor: borderColor, lineWidth: 0.16, cellPadding: 1.2 },
      footStyles: { fillColor: soft, textColor: dark, fontStyle: "bold", fontSize: 6.6, lineColor: borderColor, lineWidth: 0.2, cellPadding: 1.3 },
      margin: { left: margin, right: margin },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 1.5;
  }

  // Page guard for Declaration + Bank Details + Signature + QR
  if (y + 38 > pageHeight - 10) {
    doc.addPage();
    y = 14;
  }

  // Bottom 2-Column Box: Bank Details + Declaration | Authorised Signatory + QR
  const botH = 34;
  doc.setDrawColor(borderColor[0], borderColor[1], borderColor[2]);
  doc.setLineWidth(0.3);
  doc.rect(margin, y, contentWidth, botH);
  doc.line(midX, y, midX, y + botH);

  const bankLines = data.showBankDetails !== false ? buildBankLines(data) : [];
  let by = y + 4.2;
  if (bankLines.length > 0) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.6);
    doc.setTextColor(accent[0], accent[1], accent[2]);
    doc.text("Company's Bank Details", margin + 2, by);
    by += 3.2;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.3);
    doc.setTextColor(15, 23, 42);
    doc.text(bankLines.slice(0, 4), margin + 2, by);
    by += Math.min(bankLines.length, 4) * 3.1 + 1.5;
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(6.3);
  doc.setTextColor(accent[0], accent[1], accent[2]);
  doc.text("Declaration", margin + 2, Math.max(by, y + 18));
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6);
  doc.setTextColor(51, 65, 85);
  doc.text(
    doc.splitTextToSize(
      data.footerDeclaration ||
        "We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.",
      contentWidth * 0.5 - 4
    ).slice(0, 3),
    margin + 2,
    Math.max(by, y + 18) + 3.2
  );

  // Right: Smart QR (optional) + for Seller + Authorised Signatory
  const qrFirst = qrs[0];
  if (qrFirst) {
    drawQrCard(doc, qrFirst, midX + 2.5, y + 3, 18, accent);
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7);
  doc.setTextColor(dark[0], dark[1], dark[2]);
  doc.text(`for ${data.sellerName}`.slice(0, 34), pageWidth - margin - 2.5, y + 5, { align: "right" });
  if (data.showSignature !== false && data.signatureDataUrl?.startsWith("data:image/")) {
    try {
      doc.addImage(data.signatureDataUrl, inferImageFormat(data.signatureDataUrl), pageWidth - margin - 34, y + 9, 28, 12);
    } catch {
      // skip invalid signature
    }
  }
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.6);
  doc.setTextColor(51, 65, 85);
  doc.text("Authorised Signatory", pageWidth - margin - 2.5, y + botH - 3.2, { align: "right" });

  doc.setFontSize(6);
  doc.setTextColor(100, 116, 139);
  doc.text("This is a Computer Generated Invoice", pageWidth / 2, y + botH + 4, { align: "center" });

  const safeNum = (data.invoiceNumber || "INVOICE").replace(/[^a-zA-Z0-9_-]/g, "_");
  doc.save(`${safeNum}.pdf`);
}

/**
 * Exact 1:1 Authentic TallyPrime Classic Print Format (Pure B&W Ruled A4 Layout)
 * Includes CGST Section 31 / Rule 46 statutory details:
 *   - Full Seller Registered Address + GSTIN + State/Code + Email/Phone + PAN
 *   - Explicit Dispatch From Address (falls back to Registered Address when same)
 *   - Full Consignee (Ship to) & Buyer (Bill to) Addresses + GSTIN/UIN + State/Code + POS
 *   - Full Transport / Vehicle No. / LR-RR / e-Way Bill / Terms of Delivery 2x8 grid
 *   - Optional e-Invoice IRN / Ack No. / Ack Date + Top-Right Signed QR
 *   - Classic Tally vertical-rule item table + 2-tier HSN/SAC Tax Analysis + Tax Amount in words
 *   - Bank Details, Declaration, Authorised Signatory & Computer Generated Invoice footer
 */
function generateTallyPrimeExactPdf(
  data: PdfInvoiceData,
  qrs: ResolvedQrItem[],
  universalPayload: string
) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 8;
  const contentWidth = pageWidth - margin * 2;
  const midX = margin + contentWidth * 0.5;
  const rightQuarterX = midX + contentWidth * 0.25;
  const cur = pdfCurPrefix(data);
  const fmt = (n: number) =>
    Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cleanUnit = (u: string | undefined) =>
    String(u ?? "").replace(/[\u0000-\u001F\u007F]+/g, "").replace(/\bnot applicable\b/gi, "").trim();

  try {
    doc.setProperties({
      title: `${data.docTitle} ${data.invoiceNumber}`,
      subject: data.publicShareId ? `Invoice NanoID: ${data.publicShareId}` : data.sellerName,
      author: data.sellerName,
      keywords: universalPayload,
      creator: "EasyAccount Cloud ERP — TallyPrime Exact (Sec 31)",
    });
  } catch {
    // ignore metadata errors
  }

  doc.setDrawColor(0, 0, 0);
  doc.setTextColor(0, 0, 0);

  let y = 10;
  // Centered classic Tally title above the outer black border (NO colored banner)
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  const heading = data.docTitle || (data.isGstActive ? "Tax Invoice" : "Bill of Supply");
  doc.text(heading, pageWidth / 2, y, { align: "center" });
  const copyBadge = (data.copyBadge ?? "").trim();
  if (copyBadge) {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(6.5);
    doc.text(`(${copyBadge})`, pageWidth - margin, y, { align: "right" });
  }
  if (data.irnNo?.trim()) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.text("e-Invoice", margin, y);
  }
  y += 2.5;

  // Optional TallyPrime e-Invoice block (IRN / Ack left, Signed QR right)
  const irnQr = qrs.find((q) => q.key === "einvoice");
  if (data.irnNo?.trim()) {
    const eInvH = irnQr ? 22 : 12;
    doc.setLineWidth(0.28);
    doc.rect(margin, y, contentWidth, eInvH);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.4);
    doc.text("IRN", margin + 2, y + 4.2);
    doc.text(":", margin + 15, y + 4.2);
    doc.setFont("helvetica", "normal");
    doc.text(doc.splitTextToSize(data.irnNo.trim(), contentWidth - (irnQr ? 30 : 20)).slice(0, 2), margin + 17, y + 4.2);
    doc.setFont("helvetica", "bold");
    doc.text("Ack No.", margin + 2, y + 10);
    doc.text(":", margin + 15, y + 10);
    doc.setFont("helvetica", "normal");
    doc.text(data.irnAckNo || "—", margin + 17, y + 10);
    doc.setFont("helvetica", "bold");
    doc.text("Ack Date", margin + 2, y + 14.5);
    doc.text(":", margin + 15, y + 14.5);
    doc.setFont("helvetica", "normal");
    doc.text(data.irnAckDate ? formatDateDdMmYy(data.irnAckDate) : "—", margin + 17, y + 14.5);
    if (irnQr) {
      try {
        doc.addImage(irnQr.dataUrl, "PNG", pageWidth - margin - 20.5, y + 1, 19.5, 19.5);
      } catch {
        // skip QR if malformed
      }
    }
    y += eInvH;
  }

  // Left-side stacked statutory blocks: Seller Registered | Dispatch From | Consignee (Ship to) | Buyer (Bill to)
  const sellerAddrFull = formatFullStatutoryAddress(
    data.sellerAddress,
    data.sellerState,
    data.sellerPincode,
    data.sellerGstin,
    data.isGstActive
  );
  const sellerAddrMissing = Boolean(data.isGstActive && !sellerAddrFull);
  const hasLogo = data.showLogo !== false && Boolean(data.logoDataUrl?.startsWith("data:image/"));
  const sellerTextX = margin + 2 + (hasLogo ? 14 : 0);
  const leftTextW = contentWidth * 0.5 - 4;
  const sellerTextW = contentWidth * 0.5 - (sellerTextX - margin) - 2;

  const sellerCode = data.sellerGstin && /^\d{2}/.test(data.sellerGstin.trim()) ? data.sellerGstin.trim().slice(0, 2) : "";
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.4);
  const sellerLines = doc.splitTextToSize(
    [
      sellerAddrFull
        ? `Regd. Address: ${sellerAddrFull}`
        : sellerAddrMissing
          ? "REGISTERED ADDRESS MISSING — CGST Rule 46(a)!"
          : "",
      data.isGstActive ? `GSTIN/UIN: ${data.sellerGstin || "—"}` : "",
      data.isGstActive
        ? `State Name : ${data.sellerState || "—"}${sellerCode ? `, Code : ${sellerCode}` : ""}`
        : "",
      [
        data.sellerPhone ? `Contact : ${data.sellerPhone}` : "",
        data.sellerEmail ? `E-Mail : ${data.sellerEmail}` : "",
      ].filter(Boolean).join(" | "),
    ].filter(Boolean).join("\n"),
    sellerTextW
  ) as string[];

  const hasCustomDispatch = Boolean((data.dispatchFromAddress || "").trim() || (data.dispatchFromName || "").trim());
  const dispatchName = (hasCustomDispatch ? data.dispatchFromName : data.sellerName) || data.sellerName;
  const dispatchAddrFull = hasCustomDispatch
    ? formatFullStatutoryAddress(
        data.dispatchFromAddress,
        data.dispatchFromState || data.sellerState,
        data.dispatchFromPincode || data.sellerPincode,
        data.dispatchFromGstin || data.sellerGstin,
        data.isGstActive
      )
    : sellerAddrFull;
  const dispatchLines = doc.splitTextToSize(
    [
      dispatchAddrFull || "Same as Registered Address",
      data.isGstActive && (data.dispatchFromGstin || data.sellerGstin)
        ? `GSTIN/UIN : ${data.dispatchFromGstin || data.sellerGstin}`
        : "",
      data.dispatchFromPhone ? `Ph : ${data.dispatchFromPhone}` : "",
    ].filter(Boolean).join("\n"),
    leftTextW
  ) as string[];

  const shipGstin = data.shipToGstin || data.partyGstin || "";
  const shipCode = shipGstin && /^\d{2}/.test(shipGstin.trim()) ? shipGstin.trim().slice(0, 2) : "";
  const shipAddrFull = formatFullStatutoryAddress(
    data.shipToAddress || data.partyAddress,
    data.shipToState || data.partyState,
    data.shipToPincode || data.partyPincode,
    shipGstin,
    data.isGstActive
  );
  const shipLines = doc.splitTextToSize(
    [
      shipAddrFull || "—",
      data.isGstActive ? `GSTIN/UIN : ${shipGstin || "Unregistered"}` : "",
      data.isGstActive
        ? `State Name : ${data.shipToState || data.partyState || data.placeOfSupply || "—"}${shipCode ? `, Code : ${shipCode}` : ""}`
        : "",
      data.shipToPhone ? `Ph : ${data.shipToPhone}` : "",
    ].filter(Boolean).join("\n"),
    leftTextW
  ) as string[];

  const billGstin = data.partyGstin || "";
  const billCode = billGstin && /^\d{2}/.test(billGstin.trim()) ? billGstin.trim().slice(0, 2) : "";
  const billAddrFull = formatFullStatutoryAddress(
    data.partyAddress,
    data.partyState,
    data.partyPincode,
    billGstin,
    data.isGstActive
  );
  const billLines = doc.splitTextToSize(
    [
      billAddrFull || "—",
      data.isGstActive ? `GSTIN/UIN : ${billGstin || "Unregistered"}${data.partyPan ? ` | PAN: ${data.partyPan}` : ""}` : "",
      data.isGstActive
        ? `State Name : ${data.partyState || data.placeOfSupply || "—"}${billCode ? `, Code : ${billCode}` : ""}`
        : "",
      data.isGstActive ? `Place of Supply : ${data.placeOfSupply || data.partyState || "—"}` : "",
      data.partyPhone ? `Ph : ${data.partyPhone}` : "",
    ].filter(Boolean).join("\n"),
    leftTextW
  ) as string[];

  const sBoxH = Math.max(20, 8.5 + sellerLines.length * 2.85 + 2);
  const dBoxH = Math.max(14, 7.6 + dispatchLines.length * 2.75 + 1.8);
  const cBoxH = Math.max(17, 7.6 + shipLines.length * 2.75 + 1.8);
  const bBoxH = Math.max(18, 7.6 + billLines.length * 2.75 + 1.8);
  const leftTotalH = sBoxH + dBoxH + cBoxH + bBoxH;
  const topH = Math.max(leftTotalH, 74);

  const gridStartY = y;
  doc.setLineWidth(0.35);
  doc.rect(margin, gridStartY, contentWidth, topH);
  doc.setLineWidth(0.22);
  doc.line(midX, gridStartY, midX, gridStartY + topH);

  // Draw Left 4 Boxes
  if (hasLogo && data.logoDataUrl) {
    try {
      doc.addImage(data.logoDataUrl, inferImageFormat(data.logoDataUrl), margin + 1.8, gridStartY + 2, 12, 12);
    } catch {
      // skip invalid logo
    }
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.8);
  doc.setTextColor(0, 0, 0);
  doc.text((data.sellerName || "Business Enterprise").slice(0, 50), sellerTextX, gridStartY + 4.5);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.3);
  if (sellerAddrMissing) doc.setTextColor(180, 0, 0);
  doc.text(sellerLines, sellerTextX, gridStartY + 7.8);
  doc.setTextColor(0, 0, 0);

  let ly = gridStartY + sBoxH;
  doc.line(margin, ly, midX, ly);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(5.8);
  doc.text("Dispatch From", margin + 2, ly + 2.8);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.2);
  doc.text((dispatchName || "—").slice(0, 50), margin + 2, ly + 5.8);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.1);
  doc.text(dispatchLines, margin + 2, ly + 8.6);

  ly += dBoxH;
  doc.line(margin, ly, midX, ly);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(5.8);
  doc.text("Consignee (Ship to)", margin + 2, ly + 2.8);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.4);
  doc.text((data.shipToName || data.partyName || "—").slice(0, 50), margin + 2, ly + 5.8);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.1);
  doc.text(shipLines, margin + 2, ly + 8.6);

  ly += cBoxH;
  doc.line(margin, ly, midX, ly);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(5.8);
  doc.text("Buyer (Bill to)", margin + 2, ly + 2.8);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.4);
  doc.text((data.partyName || "Cash / Walk-in Party").slice(0, 50), margin + 2, ly + 5.8);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.1);
  doc.text(billLines, margin + 2, ly + 8.6);

  // Right 2x7 Tally Meta Grid + Full-width Terms of Delivery row
  const transporterFull = [data.transporterName || "", data.transporterId ? `(${data.transporterId})` : ""].filter(Boolean).join(" ");
  const metaRows: Array<[string, string, string, string]> = [
    ["Invoice No.", data.invoiceNumber, "Dated", formatDateDdMmYy(data.invoiceDate)],
    ["e-Way Bill No.", data.ewayBillNo || "", "Mode/Terms of Payment", data.dueDate ? `Due ${formatDateDdMmYy(data.dueDate)}` : ""],
    ["Reference No. & Date.", data.referenceNo || data.partyBillNo || "", "Other References", data.partyBillDate ? formatDateDdMmYy(data.partyBillDate) : ""],
    ["Buyer's Order No.", data.referenceNo || "", "Dated", data.partyBillDate ? formatDateDdMmYy(data.partyBillDate) : ""],
    ["Dispatch Doc No.", data.lrNo || "", "Delivery Note Date", data.ewayDate ? formatDateDdMmYy(data.ewayDate) : ""],
    ["Dispatched through", transporterFull, "Destination", data.shipToState || data.placeOfSupply || ""],
    ["Bill of Lading/LR-RR No.", data.lrNo || "", "Motor Vehicle No.", data.vehicleNo || ""],
  ];
  const termsRowH = Math.max(10, topH * 0.16);
  const metaCellH = (topH - termsRowH) / metaRows.length;
  doc.line(rightQuarterX, gridStartY, rightQuarterX, gridStartY + metaCellH * metaRows.length);
  metaRows.forEach(([k1, v1, k2, v2], i) => {
    const ry = gridStartY + i * metaCellH;
    if (i > 0) doc.line(midX, ry, pageWidth - margin, ry);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(5.5);
    doc.text(k1, midX + 1.6, ry + 2.6);
    doc.text(k2, rightQuarterX + 1.6, ry + 2.6);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.9);
    doc.text((v1 || "").slice(0, 24), midX + 1.6, ry + 6.1);
    doc.text((v2 || "").slice(0, 22), rightQuarterX + 1.6, ry + 6.1);
  });
  const termsY = gridStartY + metaCellH * metaRows.length;
  doc.line(midX, termsY, pageWidth - margin, termsY);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(5.5);
  doc.text("Terms of Delivery", midX + 1.6, termsY + 2.8);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.2);
  doc.text(
    doc.splitTextToSize(
      data.terms || (data.placeOfSupply && data.isGstActive ? `Place of Supply: ${data.placeOfSupply}` : ""),
      contentWidth * 0.5 - 3.2
    ).slice(0, 3),
    midX + 1.6,
    termsY + 5.8
  );

  y = gridStartY + topH;

  // Classic TallyPrime Item Table (vertical rules only — NO horizontal lines between items!)
  const totalQty = data.items.reduce((s, it) => s + Number(it.qty || 0), 0);
  const bodyRows: Array<Array<string | { content: string; styles?: Record<string, unknown> }>> = data.items.map((it, idx) => [
    String(idx + 1),
    { content: String(it.name ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, ""), styles: { fontStyle: "bold" } },
    data.isGstActive ? it.hsnCode || "" : "",
    `${Number(it.qty || 0).toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${cleanUnit(it.unit)}`.trim(),
    fmt(it.rate),
    cleanUnit(it.unit),
    fmt(it.taxable || it.total),
  ]);
  for (const add of data.additionalLedgers) {
    const sign = add.kind === "DISCOUNT" ? "(-)" : "";
    bodyRows.push([
      "",
      { content: add.name, styles: { fontStyle: "italic", halign: "right" } },
      "", "", "", "",
      `${sign}${fmt(add.amount)}`,
    ]);
  }
  if (data.isGstActive) {
    if (data.isInterState && data.igstTotal > 0) {
      bodyRows.push(["", { content: "OUTPUT IGST", styles: { fontStyle: "bolditalic", halign: "right" } }, "", "", "", "", fmt(data.igstTotal)]);
    } else {
      if (data.cgstTotal > 0) bodyRows.push(["", { content: "OUTPUT CGST", styles: { fontStyle: "bolditalic", halign: "right" } }, "", "", "", "", fmt(data.cgstTotal)]);
      if (data.sgstTotal > 0) bodyRows.push(["", { content: "OUTPUT SGST", styles: { fontStyle: "bolditalic", halign: "right" } }, "", "", "", "", fmt(data.sgstTotal)]);
    }
    if ((data.cessTotal ?? 0) > 0) {
      bodyRows.push(["", { content: "COMPENSATION CESS", styles: { fontStyle: "bolditalic", halign: "right" } }, "", "", "", "", fmt(data.cessTotal ?? 0)]);
    }
  }
  if (Math.abs(data.roundOff) > 0.001) {
    bodyRows.push([
      "",
      { content: "Round Off", styles: { fontStyle: "italic", halign: "right" } },
      "", "", "", "",
      `${data.roundOff < 0 ? "(-)" : ""}${fmt(Math.abs(data.roundOff))}`,
    ]);
  }

  autoTable(doc, {
    startY: y,
    head: [["Sl\nNo.", "Description of Goods", "HSN/SAC", "Quantity", "Rate", "per", `Amount`]],
    body: bodyRows,
    foot: [["", "Total", "", `${totalQty.toLocaleString("en-IN", { maximumFractionDigits: 3 })}`, "", "", `${cur} ${fmt(data.grandTotal)}`]],
    theme: "plain",
    styles: {
      textColor: [0, 0, 0],
      lineColor: [0, 0, 0],
      font: "helvetica",
    },
    headStyles: {
      fillColor: [255, 255, 255],
      textColor: [0, 0, 0],
      fontStyle: "bold",
      fontSize: 6.8,
      lineWidth: 0.22,
      halign: "center",
      cellPadding: 1.6,
    },
    bodyStyles: {
      fontSize: 7.0,
      textColor: [0, 0, 0],
      lineWidth: { left: 0.22, right: 0.22, top: 0, bottom: 0 },
      cellPadding: { top: 1.4, bottom: 1.4, left: 1.6, right: 1.6 },
    },
    footStyles: {
      fillColor: [255, 255, 255],
      textColor: [0, 0, 0],
      fontStyle: "bold",
      fontSize: 7.6,
      lineWidth: 0.25,
      cellPadding: 1.7,
    },
    columnStyles: {
      0: { halign: "center", cellWidth: 9 },
      1: { halign: "left", cellWidth: 76 },
      2: { halign: "center", cellWidth: 20 },
      3: { halign: "right", cellWidth: 25 },
      4: { halign: "right", cellWidth: 21 },
      5: { halign: "center", cellWidth: 12 },
      6: { halign: "right", cellWidth: 31, fontStyle: "bold" },
    },
    margin: { left: margin, right: margin },
  });

  y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 150);

  // Amount Chargeable (in words) + E. & O.E
  doc.setLineWidth(0.25);
  doc.rect(margin, y, contentWidth, 11);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.0);
  doc.text("Amount Chargeable (in words)", margin + 2, y + 3.4);
  doc.setFont("helvetica", "italic");
  doc.text("E. & O.E", pageWidth - margin - 2, y + 3.4, { align: "right" });
  doc.setFont("helvetica", "bold");
  doc.setFontSize(7.4);
  doc.text(doc.splitTextToSize(data.amountInWords || inrAmountInWords(data.grandTotal, cur), contentWidth - 4).slice(0, 2), margin + 2, y + 7.2);
  y += 11;

  // Classic 2-Tier TallyPrime HSN/SAC Tax Analysis Table
  if (data.isGstActive && data.items.length > 0 && data.showHsnSummary !== false) {
    const hsnMap = new Map<string, { hsn: string; taxable: number; rate: number; tax: number }>();
    for (const it of data.items) {
      const k = `${it.hsnCode || "NA"}_${it.gstPct}`;
      const ex = hsnMap.get(k) ?? { hsn: it.hsnCode || "NA", taxable: 0, rate: it.gstPct, tax: 0 };
      ex.taxable += Number(it.taxable || 0);
      ex.tax += Number(it.taxAmt || 0);
      hsnMap.set(k, ex);
    }
    const vals = Array.from(hsnMap.values());
    const totTaxable = vals.reduce((s, h) => s + h.taxable, 0);
    const totTax = vals.reduce((s, h) => s + h.tax, 0);

    const hsnHead = data.isInterState
      ? [
          [
            { content: "HSN/SAC", rowSpan: 2, styles: { valign: "middle" as const } },
            { content: "Taxable\nValue", rowSpan: 2, styles: { valign: "middle" as const } },
            { content: "Integrated Tax", colSpan: 2, styles: { halign: "center" as const } },
            { content: "Total\nTax Amount", rowSpan: 2, styles: { valign: "middle" as const } },
          ],
          ["Rate", "Amount"],
        ]
      : [
          [
            { content: "HSN/SAC", rowSpan: 2, styles: { valign: "middle" as const } },
            { content: "Taxable\nValue", rowSpan: 2, styles: { valign: "middle" as const } },
            { content: "Central Tax", colSpan: 2, styles: { halign: "center" as const } },
            { content: "State Tax", colSpan: 2, styles: { halign: "center" as const } },
            { content: "Total\nTax Amount", rowSpan: 2, styles: { valign: "middle" as const } },
          ],
          ["Rate", "Amount", "Rate", "Amount"],
        ];
    const hsnBody = vals.map((h) =>
      data.isInterState
        ? [h.hsn, fmt(h.taxable), `${h.rate}%`, fmt(h.tax), fmt(h.tax)]
        : [h.hsn, fmt(h.taxable), `${h.rate / 2}%`, fmt(h.tax / 2), `${h.rate / 2}%`, fmt(h.tax / 2), fmt(h.tax)]
    );
    const hsnFoot = data.isInterState
      ? [["Total", fmt(totTaxable), "", fmt(totTax), fmt(totTax)]]
      : [["Total", fmt(totTaxable), "", fmt(totTax / 2), "", fmt(totTax / 2), fmt(totTax)]];

    autoTable(doc, {
      startY: y,
      head: hsnHead,
      body: hsnBody,
      foot: hsnFoot,
      theme: "grid",
      headStyles: { fillColor: [255, 255, 255], textColor: [0, 0, 0], fontStyle: "bold", fontSize: 6.1, lineColor: [0, 0, 0], lineWidth: 0.2, cellPadding: 1.1, halign: "center" },
      bodyStyles: { fontSize: 6.2, textColor: [0, 0, 0], lineColor: [0, 0, 0], lineWidth: 0.18, cellPadding: 1.1, halign: "right" },
      footStyles: { fillColor: [255, 255, 255], textColor: [0, 0, 0], fontStyle: "bold", fontSize: 6.4, lineColor: [0, 0, 0], lineWidth: 0.22, cellPadding: 1.2, halign: "right" },
      columnStyles: { 0: { halign: "left" } },
      margin: { left: margin, right: margin },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y);

    doc.setLineWidth(0.22);
    doc.rect(margin, y, contentWidth, 8.5);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.2);
    doc.text("Tax Amount (in words)  :", margin + 2, y + 3.4);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.7);
    doc.text(doc.splitTextToSize(inrAmountInWords(totTax, cur), contentWidth - 36).slice(0, 2), margin + 32, y + 3.4);
    y += 8.5;
  }

  if (y + 38 > pageHeight - 10) {
    doc.addPage();
    y = 12;
  }

  // Bottom 50/50 Box: PAN + Bank Details + Declaration | for Seller + Authorised Signatory
  const botH = 34;
  doc.setLineWidth(0.3);
  doc.rect(margin, y, contentWidth, botH);
  doc.setLineWidth(0.22);
  doc.line(midX, y, midX, y + botH);

  let by = y + 3.8;
  if (data.sellerPan) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.1);
    doc.text(`Company's PAN`, margin + 2, by);
    doc.setFont("helvetica", "bold");
    doc.text(`: ${data.sellerPan}`, margin + 24, by);
    by += 3.5;
  }
  if (data.isGstActive && data.showReverseChargeLine !== false) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(5.9);
    doc.text(`Tax Payable on Reverse Charge : ${data.isRcm ? "Yes" : "No"}`, margin + 2, by);
    by += 3.5;
  }
  const bankLines = data.showBankDetails !== false ? buildBankLines(data) : [];
  if (bankLines.length > 0) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(6.2);
    doc.text("Company's Bank Details", margin + 2, by);
    by += 3.0;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.0);
    doc.text(bankLines.slice(0, 4), margin + 2, by);
    by += Math.min(bankLines.length, 4) * 2.8 + 1;
  }
  const declY = Math.max(by, y + 19.5);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(6.1);
  doc.text("Declaration", margin + 2, declY);
  doc.line(margin + 2, declY + 0.5, margin + 15.5, declY + 0.5);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(5.8);
  doc.text(
    doc.splitTextToSize(
      data.footerDeclaration ||
        "We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.",
      contentWidth * 0.5 - 4
    ).slice(0, 3),
    margin + 2,
    declY + 3.2
  );

  // Optional non-IRN compact QR on bottom-right left corner (e.g. UPI / e-Way)
  const secondaryQr = qrs.find((q) => q.key !== "einvoice");
  if (secondaryQr) {
    drawQrCard(doc, secondaryQr, midX + 2.2, y + 3, 17, [0, 0, 0]);
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(6.8);
  doc.text(`for ${data.sellerName}`.slice(0, 38), pageWidth - margin - 2.5, y + 4.8, { align: "right" });
  if (data.showSignature !== false && data.signatureDataUrl?.startsWith("data:image/")) {
    try {
      doc.addImage(data.signatureDataUrl, inferImageFormat(data.signatureDataUrl), pageWidth - margin - 33, y + 8.5, 28, 12);
    } catch {
      // skip invalid signature
    }
  }
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.4);
  doc.text("Authorised Signatory", pageWidth - margin - 2.5, y + botH - 3.0, { align: "right" });

  // Classic Tally Jurisdiction + Computer Generated footer
  doc.setFontSize(6.1);
  doc.setFont("helvetica", "bold");
  if (data.sellerState) {
    doc.text(`SUBJECT TO ${data.sellerState.toUpperCase()} JURISDICTION`, pageWidth / 2, y + botH + 4.2, { align: "center" });
  }
  doc.setFont("helvetica", "normal");
  doc.setFontSize(5.9);
  doc.text("This is a Computer Generated Invoice", pageWidth / 2, y + botH + (data.sellerState ? 7.8 : 4.2), { align: "center" });

  const safeNum = (data.invoiceNumber || "INVOICE").replace(/[^a-zA-Z0-9_-]/g, "_");
  doc.save(`${safeNum}.pdf`);
}

function generateThermalReceiptPdf(
  data: PdfInvoiceData,
  qrs: ResolvedQrItem[],
  universalPayload: string
) {
  const thermalQrsPreCount = Math.min(2, qrs.filter((q) => q.key === "payment" || q.key === "company").length);
  const thermalHeightMm = Math.max(
    180,
    Math.ceil(80 + data.items.length * 9 + data.additionalLedgers.length * 4.5 + (thermalQrsPreCount > 0 ? 32 : 0))
  );
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: [80, thermalHeightMm] });
  try {
    doc.setProperties({ title: `${data.docTitle} ${data.invoiceNumber}`, keywords: universalPayload });
  } catch {
    // ignore
  }
  const fmt = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cur = pdfCurPrefix(data);
  let y = 10;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.text(data.sellerName, 40, y, { align: "center", maxWidth: 72 });
  y += 5;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.0);
  const thermalAddr = formatFullSellerAddress(data);
  if (thermalAddr) {
    const tAddrLines = doc.splitTextToSize(thermalAddr, 72) as string[];
    doc.text(tAddrLines, 40, y, { align: "center" });
    y += tAddrLines.length * 3.2 + 0.8;
  } else if (data.isGstActive) {
    doc.setFont("helvetica", "bold");
    doc.text("ADDR MISSING — CGST RULE 46", 40, y, { align: "center" });
    doc.setFont("helvetica", "normal");
    y += 4;
  }
  if (data.isGstActive && data.sellerGstin) {
    doc.text(`GSTIN: ${data.sellerGstin}`, 40, y, { align: "center" });
    y += 4;
  }
  doc.text(`${data.docTitle} • ${data.invoiceNumber}`, 40, y, { align: "center" });
  y += 4;
  doc.text(`Date: ${formatDateDdMmYy(data.invoiceDate)} | Party: ${data.partyName}`, 40, y, { align: "center", maxWidth: 72 });
  y += 5;
  doc.line(4, y, 76, y);
  y += 4;

  for (const it of data.items) {
    doc.setFont("helvetica", "bold");
    doc.text(String(it.name ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, "").slice(0, 32), 4, y);
    y += 3.5;
    doc.setFont("helvetica", "normal");
    const safeUnit = String(it.unit ?? "").replace(/[\u0000-\u001F\u007F]+/g, "").replace(/\bnot applicable\b/gi, "").trim();
    doc.text(`${it.qty} ${safeUnit}`.trim() + ` x ${fmt(it.rate)}`, 4, y);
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
  y += 6;

  // Compact QR codes on 80mm thermal receipt (Payment UPI + Company/NanoID)
  const thermalQrs = qrs.filter((q) => q.key === "payment" || q.key === "company").slice(0, 2);
  if (thermalQrs.length > 0) {
    const qSize = 22;
    const gap = thermalQrs.length === 2 ? 6 : 0;
    const totalW = thermalQrs.length * qSize + gap;
    let qx = (80 - totalW) / 2;
    for (const q of thermalQrs) {
      try {
        doc.addImage(q.dataUrl, "PNG", qx, y, qSize, qSize);
        doc.setFont("helvetica", "bold");
        doc.setFontSize(5.5);
        doc.text(q.key === "payment" ? "Scan to Pay UPI" : "Smart Bill QR", qx + qSize / 2, y + qSize + 2.8, { align: "center" });
      } catch {
        // ignore
      }
      qx += qSize + gap;
    }
    y += qSize + 7;
  }

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.2);
  doc.text("Thank you for your business!", 40, y, { align: "center" });

  const safeNum = (data.invoiceNumber || "POS-BILL").replace(/[^a-zA-Z0-9_-]/g, "_");
  doc.save(`${safeNum}_POS.pdf`);
}
