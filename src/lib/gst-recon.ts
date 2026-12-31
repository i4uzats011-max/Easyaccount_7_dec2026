import type { GstPortalRecord, PartyProfile, Voucher } from "@/db/schema";
import { GST_STATE_CODES, verifyGstinChecksum } from "./gstin-utils";
import { formatDateDdMmYy } from "./date-format";

function normalizeIsoDateForBoe(raw: string | null | undefined): string {
  const s = (raw || "").trim();
  if (!s) return "";
  const ymd = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (ymd) return `${ymd[1]}-${ymd[2].padStart(2, "0")}-${ymd[3].padStart(2, "0")}`;
  const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  return "";
}

function normalizePortCodeForBoe(raw: string | null | undefined): string {
  return (raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function resolvePosStateCode(raw: string | null | undefined): string {
  const s = (raw || "").trim();
  if (!s) return "";
  const leading = s.match(/^(\d{2})\b/);
  if (leading) return leading[1];
  const lower = s.toLowerCase();
  const hit = GST_STATE_CODES.find((st) => st.name.toLowerCase() === lower || lower.includes(st.name.toLowerCase()));
  return hit ? hit.code : "";
}

export type GstReturnKind = "GSTR1" | "GSTR1A" | "GSTR2A" | "GSTR2B" | "GSTR3B";

export type ReconBucket =
  | "RECONCILED"
  | "MISMATCHED"
  | "BOOKS_ONLY"
  | "PORTAL_ONLY"
  | "PERIOD_MISMATCH"
  | "UNCERTAIN"
  | "MASTER_CONFLICT"
  | "EXCLUDED";

export type MismatchCategory =
  | "MATCHED"
  | "INVOICE_NO_MISMATCH"
  | "GSTIN_MISMATCH"
  | "TAXABLE_MISMATCH"
  | "INVOICE_VALUE_MISMATCH"
  | "TAX_RATE_MISMATCH"
  | "PERIOD_MISMATCH"
  | "MISSING_BOE"
  | "ONLY_BOOKS"
  | "ONLY_PORTAL";

export const MISMATCH_CATEGORY_ORDER: MismatchCategory[] = [
  "INVOICE_NO_MISMATCH",
  "GSTIN_MISMATCH",
  "TAXABLE_MISMATCH",
  "INVOICE_VALUE_MISMATCH",
  "TAX_RATE_MISMATCH",
  "PERIOD_MISMATCH",
  "MISSING_BOE",
  "ONLY_BOOKS",
  "ONLY_PORTAL",
  "MATCHED",
];

export const MISMATCH_CATEGORY_META: Record<
  MismatchCategory,
  { label: string; shortLabel: string; pillClass: string }
> = {
  MATCHED: { label: "Matched (OK)", shortLabel: "Matched", pillClass: "bg-emerald-50 text-emerald-800 border-emerald-300" },
  INVOICE_NO_MISMATCH: { label: "Invoice No. Mismatch", shortLabel: "Inv No.", pillClass: "bg-indigo-50 text-indigo-900 border-indigo-300" },
  GSTIN_MISMATCH: { label: "GSTIN Mismatch", shortLabel: "GSTIN", pillClass: "bg-fuchsia-50 text-fuchsia-900 border-fuchsia-300" },
  TAXABLE_MISMATCH: { label: "Taxable Value Mismatch", shortLabel: "Taxable", pillClass: "bg-amber-50 text-amber-950 border-amber-300" },
  INVOICE_VALUE_MISMATCH: { label: "Reconciled — Invoice Value Not Match", shortLabel: "Rec · Inv Val", pillClass: "bg-teal-50 text-teal-900 border-teal-300" },
  TAX_RATE_MISMATCH: { label: "Tax / Rate Not Match", shortLabel: "Tax/Rate", pillClass: "bg-rose-50 text-rose-900 border-rose-300" },
  PERIOD_MISMATCH: { label: "Period Mismatch", shortLabel: "Period", pillClass: "bg-purple-50 text-purple-900 border-purple-300" },
  MISSING_BOE: { label: "Missing BOE / Port", shortLabel: "No BOE", pillClass: "bg-cyan-50 text-cyan-950 border-cyan-300" },
  ONLY_BOOKS: { label: "Only in Books (Not on Portal)", shortLabel: "Only Books", pillClass: "bg-yellow-50 text-yellow-950 border-yellow-300" },
  ONLY_PORTAL: { label: "Only on Portal (Not in Books)", shortLabel: "Only Portal", pillClass: "bg-sky-50 text-sky-900 border-sky-300" },
};

export interface GstReconSectionRow {
  sectionCode: string;
  sectionTitle: string;
  partLabel: "PART_A" | "PART_B" | "SUMMARY";
  booksCount: number;
  booksTaxable: number;
  booksIgst: number;
  booksCgst: number;
  booksSgst: number;
  booksCess: number;
  booksTaxTotal: number;
  booksInvoiceTotal: number;
  portalCount: number;
  portalTaxable: number;
  portalIgst: number;
  portalCgst: number;
  portalSgst: number;
  portalCess: number;
  portalTaxTotal: number;
  portalInvoiceTotal: number;
  varianceTaxable: number;
  varianceTax: number;
}

export interface GstReconItemRow {
  id: string;
  source: "BOOKS" | "PORTAL" | "BOTH";
  bucket: ReconBucket;
  section: string;
  voucherId?: string;
  portalRecordId?: string;
  voucherNumber: string;
  invoiceNumber: string;
  invoiceDate: string;
  postingPeriod: string;
  portalPeriod: string;
  partyName: string;
  partyGstin: string;
  placeOfSupply: string;
  boeNo: string;
  portCode: string;
  booksTaxable: number;
  booksTax: number;
  booksIgst: number;
  booksCgst: number;
  booksSgst: number;
  booksTotal: number;
  portalTaxable: number;
  portalTax: number;
  portalIgst: number;
  portalCgst: number;
  portalSgst: number;
  portalTotal: number;
  varianceTax: number;
  mismatchCategory: MismatchCategory;
  reason: string;
  actionHint?: string;
  imsAction: string;
}

export interface GstReconCategorySummaryRow {
  category: MismatchCategory;
  label: string;
  shortLabel: string;
  count: number;
  taxImpact: number;
}

export interface GstReconSummaryReport {
  returnType: GstReturnKind;
  periodLabel: string;
  totalActiveVouchers: number;
  excludedCount: number;
  triage: {
    reconciled: number;
    mismatched: number;
    booksOnly: number;
    portalOnly: number;
    periodMismatch: number;
    uncertain: number;
    masterConflict: number;
  };
  totals: {
    booksCount: number;
    booksTaxable: number;
    booksTax: number;
    booksTotal: number;
    portalCount: number;
    portalTaxable: number;
    portalTax: number;
    portalTotal: number;
    varianceTax: number;
  };
  sections: GstReconSectionRow[];
  categorySummary: GstReconCategorySummaryRow[];
  sectionCategoryCounts: Record<string, Partial<Record<MismatchCategory, number>>>;
  rows: GstReconItemRow[];
}

export function toMmYyyy(isoDate: string): string {
  const s = (isoDate || "").trim();
  if (/^\d{6}$/.test(s)) return s;
  if (!s || s.length < 7) return "";
  const [y, m] = s.split("-");
  if (!y || !m || y.length !== 4) return "";
  return `${m.padStart(2, "0")}${y}`;
}

export function normalizeInvKey(raw: string | null | undefined): string {
  return (raw || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .replace(/^0+/, "");
}

function num(v: string | number | null | undefined): number {
  const n = Number(v || 0);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

function computeTaxSplit(v: Voucher, ownStateCode: string) {
  const igst = num(v.igst_amount);
  const cgst = num(v.cgst_amount);
  const sgst = num(v.sgst_amount);
  const cess = num(v.cess_amount);
  const totalGst = num(v.gst_amount);
  if (igst > 0 || cgst > 0 || sgst > 0) {
    return { igst, cgst, sgst, cess, taxTotal: Number((igst + cgst + sgst + cess).toFixed(2)) };
  }
  const partyState = resolvePosStateCode(v.place_of_supply) || (v.party_gstin || "").slice(0, 2);
  const isExport =
    /^EXP/i.test(v.gst_return_section || "") ||
    ((v.country_of_residence || "India").trim().toLowerCase() !== "india" &&
      (v.country_of_residence || "").trim().toLowerCase() !== "in" &&
      (v.country_of_residence || "").trim() !== "");
  const isInter = Boolean(v.is_import || isExport || (ownStateCode && partyState && ownStateCode !== partyState));
  if (isInter) {
    return { igst: totalGst, cgst: 0, sgst: 0, cess, taxTotal: Number((totalGst + cess).toFixed(2)) };
  }
  const half = Number((totalGst / 2).toFixed(2));
  return {
    igst: 0,
    cgst: half,
    sgst: Number((totalGst - half).toFixed(2)),
    cess,
    taxTotal: Number((totalGst + cess).toFixed(2)),
  };
}

function classifyOutwardSection(v: Voucher, ownStateCode: string, hasGlTax = false): string {
  const explicit = (v.gst_return_section || "").trim().toUpperCase();
  if (explicit === "EXPWP" || explicit === "EXPWOP" || explicit === "EXP") return "EXP";
  const g = (v.party_gstin || "").trim().toUpperCase();
  if (v.voucher_type === "CREDIT_NOTE" || v.voucher_type === "DEBIT_NOTE") {
    if (v.is_rcm) return g ? "CDNR_RCM" : "CDNUR";
    return g ? "CDNR" : "CDNUR";
  }
  if (v.is_rcm) return g ? "B2B_RCM" : "RCM";
  if (explicit && !(explicit === "NIL" && hasGlTax)) return explicit;
  if (
    ((v.country_of_residence || "India").trim().toLowerCase() !== "india" &&
      (v.country_of_residence || "").trim().toLowerCase() !== "in" &&
      (v.country_of_residence || "").trim() !== "") ||
    (v.gst_registration_type || "").toLowerCase().includes("export")
  ) {
    return "EXP";
  }
  if (g) return "B2B";
  const partyState = resolvePosStateCode(v.place_of_supply);
  const total = num(v.total_amount);
  const b2clLimit = !v.posting_date || String(v.posting_date) >= "2024-11-01" ? 100000 : 250000;
  if (ownStateCode && partyState && ownStateCode !== partyState && total > b2clLimit) return "B2CL";
  if (!hasGlTax && num(v.gst_amount) === 0 && num(v.taxable_amount) > 0) return "NIL";
  return "B2CS";
}

function classifyInwardSection(v: Voucher, hasGlTax = false): string {
  const explicit = (v.gst_return_section || "").trim().toUpperCase();
  if (v.is_import || Boolean(v.bill_of_entry_no)) {
    return explicit === "IMPGSEZ" ? "IMPGSEZ" : "IMPG";
  }
  if (v.is_eligible_for_itc === false) return "PARTB_REVERSAL";
  const hasGstin = Boolean((v.party_gstin || "").trim());
  if (v.voucher_type === "DEBIT_NOTE" || v.voucher_type === "CREDIT_NOTE") {
    if (v.is_rcm) return hasGstin ? "CDNR_RCM" : "RCM";
    return hasGstin ? "CDNR" : "CDNUR";
  }
  if (v.is_rcm) return hasGstin ? "B2B_RCM" : "RCM";
  if (explicit && explicit !== "B2B" && !(explicit === "NIL" && hasGlTax)) return explicit;
  if ((v.gst_registration_type || "").toUpperCase().includes("ISD")) return "ISD";
  if (!hasGlTax && num(v.gst_amount) === 0 && num(v.taxable_amount) > 0 && !v.is_import) return "NIL";
  return "B2B";
}

function classifyPortalSection(p: GstPortalRecord): string {
  const rawSec = (p.section || "B2B").trim().toUpperCase();
  let isRcm = false;
  try {
    const parsed = JSON.parse(p.raw_json || "{}") as Record<string, unknown>;
    const rch = String(parsed.rchrg ?? parsed.rev ?? "").trim().toUpperCase();
    isRcm = rch === "Y" || rch === "YES" || parsed.isRcm === true;
  } catch {
    // ignore malformed raw_json
  }
  if (isRcm) {
    if (rawSec === "CDNR" || rawSec === "CDN") return "CDNR_RCM";
    if (rawSec === "B2B") return "B2B_RCM";
    return "RCM";
  }
  if (rawSec === "CDN") return "CDNR";
  if (rawSec === "CDNRA" || rawSec === "CDNURA") return "CDNA";
  if (rawSec === "B2CLA") return "B2BA";
  if (rawSec === "ATA") return "AT";
  if (rawSec === "TXPA" || rawSec === "TXPDA") return "TXP";
  if (rawSec === "TDSA") return "TDS";
  if (rawSec === "ISDA") return "ISD";
  if (rawSec === "ECOM" || rawSec === "SUPECOA" || rawSec === "ECOMA") return "SUPECO";
  return rawSec;
}

function sectionMeta(returnType: GstReturnKind, code: string): { title: string; part: "PART_A" | "PART_B" | "SUMMARY" } {
  if (returnType === "GSTR1" || returnType === "GSTR1A") {
    switch (code) {
      case "B2B": return { title: "4A — B2B Invoices (Non-RCM)", part: "PART_A" };
      case "B2B_RCM": return { title: "4B — B2B Invoices (RCM)", part: "PART_A" };
      case "B2CL": return { title: "5 — B2C (Large) Inter-State", part: "PART_A" };
      case "EXP": return { title: "6A — Export Invoices (WP / WOP)", part: "PART_A" };
      case "B2CS": return { title: "7 — B2C (Small) Invoices", part: "PART_A" };
      case "NIL": return { title: "8 — Nil Rated / Exempt / Non-GST", part: "PART_A" };
      case "B2BA": return { title: "9A — Amended B2B Invoices", part: "PART_A" };
      case "CDNR": return { title: "9B — Credit / Debit Notes (Reg. Non-RCM)", part: "PART_A" };
      case "CDNR_RCM": return { title: "9B — Credit / Debit Notes (Reg. RCM)", part: "PART_A" };
      case "CDNUR": return { title: "9B — Credit / Debit Notes (Unreg.)", part: "PART_A" };
      case "CDNA": return { title: "9C — Amended Credit / Debit Notes (CDNA / CDNURA)", part: "PART_A" };
      case "B2CSA": return { title: "10 — Amended B2C (Others) (B2CSA)", part: "PART_A" };
      case "AT": return { title: "11A — Advance Received (Tax Liability / ATA)", part: "PART_A" };
      case "TXP": return { title: "11B — Advance Adjusted (TXPD / TXPA)", part: "PART_A" };
      case "SUPECO": return { title: "14 / 15 — Supplies via E-Commerce Operators", part: "PART_A" };
      default: return { title: code, part: "PART_A" };
    }
  }
  if (returnType === "GSTR3B") {
    switch (code) {
      case "B2B": return { title: "3.1(a) — Outward Taxable Supplies (B2B)", part: "SUMMARY" };
      case "B2CS": return { title: "3.1(a) — Outward Taxable Supplies (B2C)", part: "SUMMARY" };
      case "EXP": return { title: "3.1(b) — Zero-Rated Supplies (Exports / SEZ)", part: "SUMMARY" };
      case "NIL": return { title: "3.1(c)/(e) — Nil Rated / Exempt / Non-GST", part: "SUMMARY" };
      case "B2B_RCM": return { title: "3.1(d) / 4A(3) — Inward RCM (B2B)", part: "PART_A" };
      case "RCM": return { title: "3.1(d) / 4A(3) — Inward RCM (Other / Unreg.)", part: "PART_A" };
      case "B2CL": return { title: "3.2 — Inter-State Unregistered (B2CL)", part: "SUMMARY" };
      case "IMPG": return { title: "4A(1) — ITC Import of Goods (BOE)", part: "PART_A" };
      case "IMPGSEZ": return { title: "4A(2) — ITC Import from SEZ (BOE)", part: "PART_A" };
      case "ISD": return { title: "4A(4) — ITC from ISD", part: "PART_A" };
      case "PARTB_REVERSAL": return { title: "4B — ITC Reversed / Ineligible (Rule 42/43)", part: "PART_B" };
      case "CDNR": return { title: "Adj. — Credit / Debit Notes (Reg. Non-RCM)", part: "PART_A" };
      case "CDNR_RCM": return { title: "Adj. — Credit / Debit Notes (Reg. RCM)", part: "PART_A" };
      case "CDNUR": return { title: "Adj. — Credit / Debit Notes (Unreg.)", part: "PART_A" };
      default: return { title: code, part: "SUMMARY" };
    }
  }
  switch (code) {
    case "B2B": return { title: "Part A / 3(I) — B2B Supplies (Non-RCM)", part: "PART_A" };
    case "B2B_RCM": return { title: "Part A / 3(I-RCM) — B2B Supplies (RCM — Sec 9(3))", part: "PART_A" };
    case "B2BA": return { title: "Part A / 3(II) — B2B Amendments (B2BA)", part: "PART_A" };
    case "CDNR": return { title: "Part A / 3(III) — Credit / Debit Notes (Non-RCM)", part: "PART_A" };
    case "CDNR_RCM": return { title: "Part A / 3(III-RCM) — Credit / Debit Notes (RCM)", part: "PART_A" };
    case "CDNA": return { title: "Part A / 3(IV) — Credit / Debit Note Amendments (CDNA)", part: "PART_A" };
    case "CDNUR": return { title: "Part A / 3(V) — Credit / Debit Notes (Unreg.)", part: "PART_A" };
    case "ISD": return { title: "Part B / 3(VI) — Inward Supplies from ISD", part: "PART_A" };
    case "IMPG": return { title: "Part C / 4(I) — Import of Goods (BOE)", part: "PART_A" };
    case "IMPGSEZ": return { title: "Part C / 4(II) — Import from SEZ Unit / Dev.", part: "PART_A" };
    case "TDS": return { title: "Part C — TDS Credit Received (GSTR-7)", part: "PART_B" };
    case "TCS": return { title: "Part C — TCS Credit Received (E-Com / GSTR-8)", part: "PART_B" };
    case "SUPECO": return { title: "Part C — E-Commerce Operator Supplies (ECO)", part: "PART_B" };
    case "RCM": return { title: "Other — Unregistered RCM Supplies", part: "PART_A" };
    case "NIL": return { title: "Exempt / Nil Rated / Non-GST Inward", part: "PART_A" };
    case "PARTB_REVERSAL": return { title: "Part B — ITC Reversal / Ineligible ITC", part: "PART_B" };
    default: return { title: code, part: "PART_A" };
  }
}

export function buildGstReconReport(input: {
  returnType: GstReturnKind;
  periodLabel?: string;
  ownGstin?: string | null;
  vouchers: Voucher[];
  portalRecords: GstPortalRecord[];
  partyProfiles: PartyProfile[];
  /** Optional GL-side DEBIT_NOTE direction map keyed by voucher.id; defaults to INWARD when absent. */
  debitNoteDirections?: Map<string, "OUTWARD" | "INWARD" | "OTHER">;
  /** Optional GL-side GST split fallback for vouchers where header gst_amount=0 (e.g. Tally XML imports). */
  glTaxSplits?: Map<string, { taxable: number; igst: number; cgst: number; sgst: number; cess: number; taxTotal: number }>;
}): GstReconSummaryReport {
  const { returnType, vouchers, portalRecords, partyProfiles, debitNoteDirections, glTaxSplits } = input;
  const dnDirOf = (v: Voucher): "OUTWARD" | "INWARD" | "OTHER" =>
    debitNoteDirections?.get(v.id) ?? "INWARD";
  const ownStateCode = (input.ownGstin || "").slice(0, 2);
  const partyMap = new Map(
    partyProfiles.map((p) => [p.name.trim().toUpperCase(), p])
  );

  const isOutward = returnType === "GSTR1" || returnType === "GSTR1A";
  const scopedVouchers = vouchers.filter((v) => {
    if (v.voucher_type === "DEBIT_NOTE") {
      const dir = dnDirOf(v);
      if (dir === "OTHER") return false;
      if (isOutward) return dir === "OUTWARD";
      if (returnType === "GSTR3B") return true;
      return dir === "INWARD";
    }
    if (isOutward) return v.voucher_type === "SALES" || v.voucher_type === "CREDIT_NOTE";
    if (v.voucher_type === "JOURNAL") return Boolean(glTaxSplits?.has(v.id));
    if (returnType === "GSTR3B") return ["SALES", "CREDIT_NOTE", "PURCHASE", "EXPENSE"].includes(v.voucher_type);
    return v.voucher_type === "PURCHASE" || (v.voucher_type === "EXPENSE" && num(v.gst_amount) > 0);
  });
  // Index Portal records for the active return type FIRST so GSTR-1A scopes strictly to GSTR-1A entries!
  const scopedPortal = portalRecords.filter(
    (p) => p.return_type === returnType || (returnType === "GSTR2B" && p.return_type === "IMS")
  );
  const gstr1aPortalInvKeys = new Set<string>();
  if (returnType === "GSTR1A") {
    for (const p of scopedPortal) {
      const ni = normalizeInvKey(p.inum);
      if (ni) gstr1aPortalInvKeys.add(ni);
      const ctin = (p.ctin || "").trim().toUpperCase();
      if (ctin && ni) gstr1aPortalInvKeys.add(`${ctin}:${ni}`);
    }
  }

  const rawActiveVouchers = scopedVouchers.filter((v) => v.status === "POSTED");
  const activeVouchers =
    returnType === "GSTR1A"
      ? rawActiveVouchers.filter((v) => {
          const sec = String(v.gst_return_section || "").toUpperCase();
          const sub = String(v.voucher_sub_type || "").toUpperCase();
          if (sec.includes("1A") || sec.includes("AMEND") || sub.includes("1A") || sub.includes("AMEND")) return true;
          if ((v.original_invoice_no || "").trim() !== "") return true;
          const vKey = normalizeInvKey(v.voucher_number || v.supplier_invoice_no || "");
          const gKey = (v.party_gstin || "").trim().toUpperCase();
          return Boolean(
            (vKey && gstr1aPortalInvKeys.has(vKey)) ||
            (gKey && vKey && gstr1aPortalInvKeys.has(`${gKey}:${vKey}`))
          );
        })
      : rawActiveVouchers;
  const excludedCount = scopedVouchers.length - rawActiveVouchers.length;

  // Build section accumulator (full schema groups including separate B2B_RCM & CDNR_RCM across R1/1A/2A/2B/3B)
  const sectionOrder =
    returnType === "GSTR3B"
      ? ["B2B", "B2CS", "EXP", "NIL", "B2B_RCM", "RCM", "B2CL", "IMPG", "IMPGSEZ", "ISD", "PARTB_REVERSAL", "CDNR", "CDNR_RCM", "CDNUR"]
      : isOutward
        ? ["B2B", "B2B_RCM", "B2CL", "EXP", "B2CS", "NIL", "B2BA", "CDNR", "CDNR_RCM", "CDNUR", "CDNA", "AT", "TXP", "SUPECO"]
        : ["B2B", "B2B_RCM", "B2BA", "CDNR", "CDNR_RCM", "CDNA", "CDNUR", "ISD", "IMPG", "IMPGSEZ", "TDS", "TCS", "SUPECO", "RCM", "NIL", "PARTB_REVERSAL"];
  const sectionsMap = new Map<string, GstReconSectionRow>();

  const ensureSection = (code: string) => {
    const existing = sectionsMap.get(code);
    if (existing) return existing;
    const meta = sectionMeta(returnType, code);
    const created: GstReconSectionRow = {
      sectionCode: code,
      sectionTitle: meta.title,
      partLabel: meta.part,
      booksCount: 0,
      booksTaxable: 0,
      booksIgst: 0,
      booksCgst: 0,
      booksSgst: 0,
      booksCess: 0,
      booksTaxTotal: 0,
      booksInvoiceTotal: 0,
      portalCount: 0,
      portalTaxable: 0,
      portalIgst: 0,
      portalCgst: 0,
      portalSgst: 0,
      portalCess: 0,
      portalTaxTotal: 0,
      portalInvoiceTotal: 0,
      varianceTaxable: 0,
      varianceTax: 0,
    };
    sectionsMap.set(code, created);
    return created;
  };
  for (const s of sectionOrder) ensureSection(s);

  const portalByComposite = new Map<string, GstPortalRecord[]>();
  const portalByGstin = new Map<string, GstPortalRecord[]>();
  const portalByInvNorm = new Map<string, GstPortalRecord[]>();
  const matchedPortalIds = new Set<string>();

  for (const p of scopedPortal) {
    const ctin = (p.ctin || "").trim().toUpperCase();
    const pSec = classifyPortalSection(p);
    const isImpP = pSec === "IMPG" || pSec === "IMPGSEZ";
    const normInum = normalizeInvKey(p.inum);
    const key =
      isImpP && (p.boe_no || p.inum)
        ? `BOE:${normalizeInvKey(p.boe_no || p.inum)}`
        : pSec === "CDNR" || pSec === "CDNUR" || pSec === "CDNR_RCM"
          ? `CDN:${ctin}:${normInum}`
          : `${ctin}:${normInum}`;
    const bucket = portalByComposite.get(key) || [];
    bucket.push(p);
    portalByComposite.set(key, bucket);
    if (!isImpP && ctin.length === 15) {
      const gList = portalByGstin.get(ctin) || [];
      gList.push(p);
      portalByGstin.set(ctin, gList);
    }
    if (!isImpP && normInum.length >= 3) {
      const iList = portalByInvNorm.get(normInum) || [];
      iList.push(p);
      portalByInvNorm.set(normInum, iList);
    }
  }

  const rows: GstReconItemRow[] = [];
  const triage = {
    reconciled: 0,
    mismatched: 0,
    booksOnly: 0,
    portalOnly: 0,
    periodMismatch: 0,
    uncertain: 0,
    masterConflict: 0,
  };

  for (const v of activeVouchers) {
    const isOutwardDn = v.voucher_type === "DEBIT_NOTE" && dnDirOf(v) === "OUTWARD";
    const vIsOutward = v.voucher_type === "SALES" || v.voucher_type === "CREDIT_NOTE" || isOutwardDn;
    const sign = v.voucher_type === "CREDIT_NOTE" || (v.voucher_type === "DEBIT_NOTE" && !isOutwardDn) ? -1 : 1;
    const rawIsImport = Boolean(v.is_import || v.bill_of_entry_no);
    const glFallback = !rawIsImport && num(v.gst_amount) === 0 ? glTaxSplits?.get(v.id) : undefined;
    const hasGlTax = Boolean(glFallback && glFallback.taxTotal > 0);
    const secCode = vIsOutward
      ? classifyOutwardSection(v, ownStateCode, hasGlTax)
      : classifyInwardSection(v, hasGlTax);
    const sec = ensureSection(secCode);

    const isImportRow = secCode === "IMPG" || secCode === "IMPGSEZ" || rawIsImport;
    const rawBooksTaxable = isImportRow && num(v.assessable_value) > 0
      ? num(v.assessable_value)
      : glFallback
        ? glFallback.taxable > 0
          ? glFallback.taxable
          : Math.max(0, Number((Math.abs(num(v.total_amount)) - glFallback.taxTotal).toFixed(2)))
        : num(v.taxable_amount);
    const txval = rawBooksTaxable * sign;
    const split = glFallback
      ? { igst: glFallback.igst, cgst: glFallback.cgst, sgst: glFallback.sgst, cess: glFallback.cess, taxTotal: glFallback.taxTotal }
      : computeTaxSplit(v, ownStateCode);
    const bIgst = split.igst * sign;
    const bCgst = split.cgst * sign;
    const bSgst = split.sgst * sign;
    const bCess = split.cess * sign;
    const bTax = split.taxTotal * sign;
    // Preserve actual voucher total_amount when present so Taxable+GST vs Invoice Total differences surface under "Reconciled — Invoice Value Not Match"
    const bTot =
      glFallback || Math.abs(num(v.total_amount)) <= 0.01
        ? Number((txval + bTax).toFixed(2))
        : num(v.total_amount) * sign;

    sec.booksCount += 1;
    sec.booksTaxable = Number((sec.booksTaxable + txval).toFixed(2));
    sec.booksIgst = Number((sec.booksIgst + bIgst).toFixed(2));
    sec.booksCgst = Number((sec.booksCgst + bCgst).toFixed(2));
    sec.booksSgst = Number((sec.booksSgst + bSgst).toFixed(2));
    sec.booksCess = Number((sec.booksCess + bCess).toFixed(2));
    sec.booksTaxTotal = Number((sec.booksTaxTotal + bTax).toFixed(2));
    sec.booksInvoiceTotal = Number((sec.booksInvoiceTotal + bTot).toFixed(2));

    // For Outward Sales/GSTR-1, our own voucher_number IS the tax invoice number (supplier_invoice_no may hold stale ref/buyer PO).
    // For Inward Purchase/GSTR-2A/2B, supplier_invoice_no is the supplier's tax invoice number.
    const invNo = vIsOutward
      ? (v.voucher_number || v.supplier_invoice_no || "").trim()
      : (v.supplier_invoice_no || v.voucher_number || "").trim();
    const g = (v.party_gstin || "").trim().toUpperCase();
    const postingPeriod = toMmYyyy(v.posting_date);
    const partyMaster = partyMap.get(v.party_name.trim().toUpperCase());
    const masterGstin = (partyMaster?.gstin || "").trim().toUpperCase();

    // Detect real uncertain / master conflict (ignore stale UNCERTAIN badge when reason is empty and data is valid!)
    let uncertainReason = (v.gst_uncertain_reason || "").trim();
    if (!uncertainReason && v.is_import && !v.bill_of_entry_no) {
      uncertainReason = "Missing Bill of Entry (BOE) No for Customs Import";
    } else if (!uncertainReason && g && !verifyGstinChecksum(g)) {
      uncertainReason = `Invalid GSTIN format/checksum (${g})`;
    } else if (!uncertainReason && !vIsOutward && !v.is_import && bTax > 0 && !g) {
      uncertainReason = "Taxable purchase missing Supplier GSTIN (B2B vs Unregistered)";
    }

    const hasMasterConflict = Boolean(masterGstin && g && masterGstin !== g);

    const lookupKey =
      isImportRow && v.bill_of_entry_no
        ? `BOE:${normalizeInvKey(v.bill_of_entry_no)}`
        : secCode === "CDNR" || secCode === "CDNUR" || secCode === "CDNR_RCM"
          ? `CDN:${g}:${normalizeInvKey(invNo)}`
          : `${g}:${normalizeInvKey(invNo)}`;
    const portalCandidates = portalByComposite.get(lookupKey) || [];
    const bBoeDateNorm = isImportRow ? normalizeIsoDateForBoe(v.bill_of_entry_date) : "";
    const bPortNorm = isImportRow ? normalizePortCodeForBoe(v.port_code) : "";
    const matchedPortal = isImportRow
      ? portalCandidates.find(
          (p) =>
            !matchedPortalIds.has(p.id) &&
            bBoeDateNorm &&
            normalizeIsoDateForBoe(p.idt) === bBoeDateNorm &&
            bPortNorm &&
            normalizePortCodeForBoe(p.port_code) === bPortNorm
        ) ||
        portalCandidates.find(
          (p) =>
            !matchedPortalIds.has(p.id) &&
            bBoeDateNorm &&
            normalizeIsoDateForBoe(p.idt) === bBoeDateNorm
        ) ||
        portalCandidates.find((p) => !matchedPortalIds.has(p.id) && (toMmYyyy(p.ret_period || "") || p.ret_period || "") === postingPeriod) ||
        portalCandidates.find((p) => !matchedPortalIds.has(p.id))
      : portalCandidates.find((p) => !matchedPortalIds.has(p.id) && (toMmYyyy(p.ret_period || "") || p.ret_period || "") === postingPeriod) ||
        portalCandidates.find((p) => !matchedPortalIds.has(p.id));
    const matchMode: "EXACT" | "NONE" = matchedPortal ? "EXACT" : "NONE";
    void matchMode;

    const vIsCdn = secCode === "CDNR" || secCode === "CDNUR" || secCode === "CDNR_RCM";
    const vIsRcm = secCode === "B2B_RCM" || secCode === "CDNR_RCM" || secCode === "RCM";
    const compatibleFamily = (p: GstPortalRecord): boolean => {
      const pSec = classifyPortalSection(p);
      const pIsCdn = pSec === "CDNR" || pSec === "CDNUR" || pSec === "CDNR_RCM";
      const pIsRcm = pSec === "B2B_RCM" || pSec === "CDNR_RCM" || pSec === "RCM";
      return vIsCdn === pIsCdn && vIsRcm === pIsRcm;
    };

    // Strict Matching Rule:
    // - Import Purchases (IMPG / IMPGSEZ): matched by BOE No. + BOE Date (checked above).
    // - Domestic B2B & Credit/Debit Notes (CDNR / CDNUR / B2B): matched strictly by BOTH GSTIN + Bill/Note No.
    //   If both GSTIN and Bill/Note No. are NOT found on the other side, keep them strictly in BOOKS_ONLY / PORTAL_ONLY
    //   (never auto-pair unrelated bill numbers or GSTINs into Mismatched!). Surface a non-binding hint only.
    let possibleAltHint = "";
    if (!matchedPortal && !isImportRow && g.length === 15) {
      const sameGstinList = (portalByGstin.get(g) || []).filter((p) => !matchedPortalIds.has(p.id) && compatibleFamily(p));
      const invDiffHit =
        sameGstinList.find((p) => {
          const pTx = Math.abs(num(p.txval));
          const pT = Math.abs(num(p.iamt) + num(p.camt) + num(p.samt) + num(p.csamt));
          const pPer = toMmYyyy(p.ret_period || "") || p.ret_period || "";
          return Math.abs(Math.abs(txval) - pTx) <= 2 && Math.abs(Math.abs(bTax) - pT) <= 2 && pPer === postingPeriod;
        }) ||
        sameGstinList.find((p) => {
          const pTx = Math.abs(num(p.txval));
          const pT = Math.abs(num(p.iamt) + num(p.camt) + num(p.samt) + num(p.csamt));
          return Math.abs(Math.abs(txval) - pTx) <= 2 && Math.abs(Math.abs(bTax) - pT) <= 2;
        });
      if (invDiffHit) {
        possibleAltHint = `Hint: Same GSTIN & amount found on Portal under ${vIsCdn ? "Note" : "Bill"} No. "${invDiffHit.inum}" (${invDiffHit.ret_period || ""}) — kept in Books Only because ${vIsCdn ? "Note" : "Bill"} No. does not match.`;
      }
    }
    if (!matchedPortal && !isImportRow && !possibleAltHint && normalizeInvKey(invNo).length >= 3) {
      const sameInvList = (portalByInvNorm.get(normalizeInvKey(invNo)) || []).filter((p) => !matchedPortalIds.has(p.id) && compatibleFamily(p));
      const gstDiffHit = sameInvList.find((p) => {
        const pCtin = (p.ctin || "").trim().toUpperCase();
        if (!pCtin || pCtin === g) return false;
        const pTx = Math.abs(num(p.txval));
        const pT = Math.abs(num(p.iamt) + num(p.camt) + num(p.samt) + num(p.csamt));
        return Math.abs(Math.abs(txval) - pTx) <= 2 && Math.abs(Math.abs(bTax) - pT) <= 2;
      });
      if (gstDiffHit) {
        possibleAltHint = `Hint: Same ${vIsCdn ? "Note" : "Bill"} No. & amount found on Portal under GSTIN "${gstDiffHit.ctin}" — kept in Books Only because GSTIN does not match.`;
      }
    }

    let bucket: ReconBucket = "BOOKS_ONLY";
    let mismatchCategory: MismatchCategory = "ONLY_BOOKS";
    let pTaxable = 0, pTax = 0, pIgst = 0, pCgst = 0, pSgst = 0, pTot = 0;
    let portalPeriod = v.gst_portal_period || "";
    let reason = uncertainReason;
    let actionHint = "";

    if (matchedPortal) {
      matchedPortalIds.add(matchedPortal.id);
      pTaxable = num(matchedPortal.txval);
      pIgst = num(matchedPortal.iamt);
      pCgst = num(matchedPortal.camt);
      pSgst = num(matchedPortal.samt);
      pTax = Number((pIgst + pCgst + pSgst + num(matchedPortal.csamt)).toFixed(2));
      const rawPTot = num(matchedPortal.val);
      pTot = Math.abs(rawPTot) <= 0.01 ? Number((pTaxable + pTax).toFixed(2)) : rawPTot;
      portalPeriod = toMmYyyy(matchedPortal.ret_period || "") || matchedPortal.ret_period || portalPeriod;

      const diffTaxable = Math.abs(Math.abs(txval) - Math.abs(pTaxable));
      const diffTax = Math.abs(Math.abs(bTax) - Math.abs(pTax));
      const diffInvVal = Math.abs(Math.abs(bTot) - Math.abs(pTot));
      const diffIgst = Math.abs(Math.abs(bIgst) - Math.abs(pIgst));
      const diffCgst = Math.abs(Math.abs(bCgst) - Math.abs(pCgst));
      const diffSgst = Math.abs(Math.abs(bSgst) - Math.abs(pSgst));
      const headSwap =
        (Math.abs(bIgst) > 1 && Math.abs(pCgst + pSgst) > 1 && Math.abs(pIgst) <= 1) ||
        (Math.abs(bCgst + bSgst) > 1 && Math.abs(pIgst) > 1 && Math.abs(pCgst + pSgst) <= 1);
      const signedDispTaxDiff = (Math.abs(bTax) - Math.abs(pTax)).toFixed(2);
      const signedDispTaxableDiff = (Math.abs(txval) - Math.abs(pTaxable)).toFixed(2);
      const signedDispInvDiff = (Math.abs(bTot) - Math.abs(pTot)).toFixed(2);

      const bRate = Math.abs(txval) > 1 ? (Math.abs(bTax) / Math.abs(txval)) * 100 : 0;
      const pRate = Math.abs(pTaxable) > 1 ? (Math.abs(pTax) / Math.abs(pTaxable)) * 100 : 0;
      const sameRate = Math.abs(txval) > 1 && Math.abs(pTaxable) > 1 && Math.abs(bRate - pRate) <= 0.35;

      if (isImportRow) {
        // Strict 5-Point BOE Reconciliation Rule (Applies ONLY to IMPG / IMPGSEZ Bill of Entry entries):
        // 1) BOE No.  2) BOE Date  3) Port Code  4) Taxable/Assessable Value  5) GST (IGST) Value
        const bBoeNo = (v.bill_of_entry_no || "").trim();
        const pBoeNo = (matchedPortal.boe_no || matchedPortal.inum || "").trim();
        const pBoeDateNorm = normalizeIsoDateForBoe(matchedPortal.idt);
        const pPortNorm = normalizePortCodeForBoe(matchedPortal.port_code);

        const boeNoOk = Boolean(bBoeNo && pBoeNo && normalizeInvKey(bBoeNo) === normalizeInvKey(pBoeNo));
        const boeDateOk = Boolean(bBoeDateNorm && pBoeDateNorm && bBoeDateNorm === pBoeDateNorm);
        const portOk = Boolean(bPortNorm && pPortNorm && bPortNorm === pPortNorm);
        const taxableOk = diffTaxable <= 1;
        const gstOk = diffTax <= 1 && !headSwap;

        const failedFields: string[] = [];
        if (!boeNoOk) failedFields.push(`BOE No. (Books "${bBoeNo || "—"}" vs Portal "${pBoeNo || "—"}")`);
        if (!boeDateOk) failedFields.push(`BOE Date (Books "${bBoeDateNorm ? formatDateDdMmYy(bBoeDateNorm) : "Missing"}" vs Portal "${pBoeDateNorm ? formatDateDdMmYy(pBoeDateNorm) : "Missing"}")`);
        if (!portOk) failedFields.push(`Port Code (Books "${bPortNorm || "Missing"}" vs Portal "${pPortNorm || "Missing"}")`);
        if (!taxableOk) failedFields.push(`Taxable/Assessable diff ₹${signedDispTaxableDiff} (Books ₹${Math.abs(txval).toFixed(2)} vs Portal ₹${Math.abs(pTaxable).toFixed(2)})`);
        if (!gstOk) failedFields.push(`GST/IGST diff ₹${signedDispTaxDiff}${headSwap ? " [IGST vs CGST+SGST swap]" : ""} (Books ₹${Math.abs(bTax).toFixed(2)} vs Portal ₹${Math.abs(pTax).toFixed(2)})`);

        if (uncertainReason) {
          bucket = "UNCERTAIN";
          mismatchCategory = "MISSING_BOE";
          actionHint = "Click Alter to complete missing BOE No., BOE Date, Port Code, and Assessable Value.";
        } else if (failedFields.length === 0) {
          if (portalPeriod && postingPeriod && portalPeriod !== postingPeriod) {
            bucket = "PERIOD_MISMATCH";
            mismatchCategory = "PERIOD_MISMATCH";
            reason = `BOE 5/5 Matched ✓ (No., Date, Port, Taxable & GST) — Filing Period differs (Books ${postingPeriod} vs Portal ${portalPeriod})`;
            actionHint = `Shift Effective Date to ${portalPeriod} so ITC aligns with ICEGATE / GSTR-2B filing period.`;
          } else if (diffInvVal > 1) {
            bucket = "RECONCILED";
            mismatchCategory = "INVOICE_VALUE_MISMATCH";
            reason = `BOE Reconciled (5/5: Taxable + IGST ✓) — Invoice Value Not Match: ₹${signedDispInvDiff} (Books ₹${Math.abs(bTot).toFixed(2)} vs Portal ₹${Math.abs(pTot).toFixed(2)})`;
            actionHint = "ITC Safe (BOE, Date, Port, Taxable & IGST match). Check customs fine/penalty, round-off, or non-GST additions in total.";
          } else {
            bucket = "RECONCILED";
            mismatchCategory = "MATCHED";
            reason = `BOE Reconciled ✓ (5/5: BOE ${bBoeNo} · Date ${formatDateDdMmYy(bBoeDateNorm)} · Port ${bPortNorm} · Taxable & IGST matched)`;
          }
        } else if (!boeNoOk || !boeDateOk || !portOk) {
          bucket = !bBoeNo || !bBoeDateNorm || !bPortNorm || !pBoeDateNorm || !pPortNorm ? "UNCERTAIN" : "MISMATCHED";
          mismatchCategory = "MISSING_BOE";
          reason = `BOE Field Mismatch — ${failedFields.join(" | ")}`;
          actionHint = "Click Alter to verify BOE No., BOE Date, and 6-char Port Code against the ICEGATE Bill of Entry.";
        } else if (!gstOk) {
          bucket = "MISMATCHED";
          mismatchCategory = "TAX_RATE_MISMATCH";
          reason = `BOE Tax / GST Mismatch — ${failedFields.join(" | ")}`;
          actionHint = "Check IGST challan amount on Bill of Entry (never split Import IGST into CGST+SGST).";
        } else {
          bucket = "MISMATCHED";
          mismatchCategory = "TAXABLE_MISMATCH";
          reason = `BOE Taxable / Assessable Mismatch — ${failedFields.join(" | ")}`;
          actionHint = "Reconcile Assessable Value + BCD + SWS base on Import Purchase vs ICEGATE BOE.";
        }
      } else if (uncertainReason) {
        bucket = "UNCERTAIN";
        mismatchCategory = /boe/i.test(uncertainReason) ? "MISSING_BOE" : "GSTIN_MISMATCH";
        actionHint = "Click Fix to update BOE No., GSTIN, or Place of Supply (or mark Excluded).";
      } else if (hasMasterConflict) {
        bucket = "MASTER_CONFLICT";
        mismatchCategory = "GSTIN_MISMATCH";
        reason = `Voucher GSTIN (${g}) mismatches Party Master (${masterGstin})`;
        actionHint = "Update Party Master GSTIN or correct GSTIN on this voucher.";
      } else if (portalPeriod && postingPeriod && portalPeriod !== postingPeriod) {
        bucket = "PERIOD_MISMATCH";
        mismatchCategory = "PERIOD_MISMATCH";
        reason = `Books period ${postingPeriod} vs Portal period ${portalPeriod}`;
        actionHint = `Shift Effective Date to ${portalPeriod} (or reconcile/claim ITC in the portal return month).`;
      } else if (diffTaxable <= 1 && diffTax <= 1 && !headSwap && diffInvVal <= 1) {
        bucket = "RECONCILED";
        mismatchCategory = "MATCHED";
        reason = isImportRow
          ? "Exact Match (Import Taxable + GST = Invoice)"
          : glFallback
            ? "Exact Match (Recovered from GL Tax Lines)"
            : "Exact Match";
      } else if (headSwap || (diffTax > 1 && !sameRate)) {
        bucket = "MISMATCHED";
        mismatchCategory = "TAX_RATE_MISMATCH";
        const headParts: string[] = [];
        if (headSwap) headParts.push("IGST vs CGST+SGST head mismatch (check Place of Supply)");
        if (diffIgst > 1) headParts.push(`IGST diff ₹${(Math.abs(bIgst) - Math.abs(pIgst)).toFixed(2)}`);
        if (diffCgst > 1) headParts.push(`CGST diff ₹${(Math.abs(bCgst) - Math.abs(pCgst)).toFixed(2)}`);
        if (diffSgst > 1) headParts.push(`SGST diff ₹${(Math.abs(bSgst) - Math.abs(pSgst)).toFixed(2)}`);
        reason = `Tax / Rate Mismatch: Tax diff ₹${signedDispTaxDiff} | Taxable diff ₹${signedDispTaxableDiff}${headParts.length ? ` (${headParts.join(", ")})` : ""}`;
        actionHint = headSwap
          ? "Correct Place of Supply (intra vs inter-state) on voucher or ask supplier to amend."
          : "Verify GST rate % / credit note on voucher vs portal; ask supplier to amend in GSTR-1A or Reject in IMS.";
      } else if (diffTaxable > 1) {
        bucket = "MISMATCHED";
        mismatchCategory = "TAXABLE_MISMATCH";
        reason = `Taxable Value Mismatch: ₹${signedDispTaxableDiff} (Books ₹${Math.abs(txval).toFixed(2)} vs Portal ₹${Math.abs(pTaxable).toFixed(2)}${diffTax > 1 ? ` · Tax diff ₹${signedDispTaxDiff} at same rate ~${bRate.toFixed(1)}%` : ""})`;
        actionHint = "Check trade discount, freight/packing addition, or taxable base split on bill vs portal.";
      } else if (diffTax > 1) {
        bucket = "MISMATCHED";
        mismatchCategory = "TAX_RATE_MISMATCH";
        reason = `Tax / Rate Mismatch: Tax diff ₹${signedDispTaxDiff} (Books ₹${Math.abs(bTax).toFixed(2)} vs Portal ₹${Math.abs(pTax).toFixed(2)})`;
        actionHint = "Verify GST rate % / credit note on voucher vs portal; ask supplier to amend in GSTR-1A or Reject in IMS.";
      } else {
        bucket = "RECONCILED";
        mismatchCategory = "INVOICE_VALUE_MISMATCH";
        reason = `Reconciled (Taxable + GST ✓) — Invoice Value Not Match: ₹${signedDispInvDiff} (Books ₹${Math.abs(bTot).toFixed(2)} vs Portal ₹${Math.abs(pTot).toFixed(2)})`;
        actionHint = "ITC Safe (Taxable & GST match). Check round-off, TCS u/s 206C, or non-GST line additions in Invoice Total.";
      }
    } else if (uncertainReason) {
      bucket = "UNCERTAIN";
      mismatchCategory = /boe/i.test(uncertainReason) ? "MISSING_BOE" : "GSTIN_MISMATCH";
      actionHint = "Click Fix to enter missing BOE No., valid GSTIN, or Place of Supply (or mark Excluded).";
    } else if (hasMasterConflict) {
      bucket = "MASTER_CONFLICT";
      mismatchCategory = "GSTIN_MISMATCH";
      reason = `Voucher GSTIN (${g}) mismatches Party Master (${masterGstin})`;
      actionHint = "Align GSTIN between Party Master and voucher so portal matching succeeds.";
    } else {
      bucket = "BOOKS_ONLY";
      mismatchCategory = v.is_import && !v.bill_of_entry_no ? "MISSING_BOE" : !g && !v.is_import ? "GSTIN_MISMATCH" : "ONLY_BOOKS";
      if (scopedPortal.length === 0) {
        reason = isImportRow
          ? "No IMPG portal records loaded for this return/period yet"
          : "Awaiting Portal Sync (no portal data loaded for this period)";
        actionHint = isImportRow
          ? "Run 'Import API' or upload ICEGATE / GSTR-2B IMPG JSON for this period (for GSTR-2B, start from Aug 2020)."
          : "Run 'Import API' or 'Import JSON' for this period (for GSTR-2B, start from Aug 2020).";
      } else if (!g && !v.is_import) {
        reason = "Missing Party GSTIN — cannot match against B2B portal records";
        actionHint = "Add supplier/customer GSTIN on voucher if B2B, or confirm it is Unregistered/B2CS.";
      } else if (isImportRow) {
        const hasImpgPortal = scopedPortal.some((p) => {
          const ps = classifyPortalSection(p);
          return ps === "IMPG" || ps === "IMPGSEZ";
        });
        reason = hasImpgPortal
          ? `Import BOE ${v.bill_of_entry_no || "—"} (Date ${bBoeDateNorm ? formatDateDdMmYy(bBoeDateNorm) : "—"}, Port ${bPortNorm || "—"}) not found in Portal IMPG records`
          : `No IMPG portal records synced for this period (other sections are loaded)`;
        actionHint = hasImpgPortal
          ? "Verify BOE No., BOE Date & Port Code on voucher against the ICEGATE / GSTR-2B IMPG tab."
          : "Sync GSTR-2B / ICEGATE IMPG records for this month via 'Import API' or 'Import JSON'.";
      } else {
        reason = vIsCdn
          ? "Available Only in Books (GSTIN + Credit/Debit Note No. not found on Portal)"
          : "Available Only in Books (GSTIN + Bill No. not found on Portal)";
        actionHint = possibleAltHint || (vIsCdn
          ? "Verify Party GSTIN & Credit/Debit Note No., or ask counterparty to report it."
          : "Verify supplier GSTIN & Invoice No., or ask supplier to file/amend in GSTR-1.");
      }
    }

    if (bucket === "RECONCILED") triage.reconciled += 1;
    else if (bucket === "MISMATCHED") triage.mismatched += 1;
    else if (bucket === "BOOKS_ONLY") triage.booksOnly += 1;
    else if (bucket === "PERIOD_MISMATCH") triage.periodMismatch += 1;
    else if (bucket === "UNCERTAIN") triage.uncertain += 1;
    else if (bucket === "MASTER_CONFLICT") triage.masterConflict += 1;

    rows.push({
      id: v.id,
      source: matchedPortal ? "BOTH" : "BOOKS",
      bucket,
      section: secCode,
      voucherId: v.id,
      portalRecordId: matchedPortal?.id,
      voucherNumber: v.voucher_number,
      invoiceNumber: invNo,
      // For outward GSTR-1/1A, posting_date is our tax invoice date (ignore stale Tally reference date in supplier_invoice_date).
      invoiceDate: vIsOutward ? v.posting_date : (v.supplier_invoice_date || v.posting_date),
      postingPeriod,
      portalPeriod,
      partyName: v.party_name || "Cash / Counter",
      partyGstin: g,
      placeOfSupply: v.place_of_supply || "",
      boeNo: v.bill_of_entry_no || "",
      portCode: v.port_code || "",
      booksTaxable: txval,
      booksTax: bTax,
      booksIgst: bIgst,
      booksCgst: bCgst,
      booksSgst: bSgst,
      booksTotal: bTot,
      portalTaxable: pTaxable,
      portalTax: pTax,
      portalIgst: pIgst,
      portalCgst: pCgst,
      portalSgst: pSgst,
      portalTotal: pTot,
      varianceTax: Number((bTax - pTax).toFixed(2)),
      mismatchCategory,
      reason,
      actionHint,
      imsAction: matchedPortal?.ims_action || "PENDING",
    });
  }

  // Add unmatched PORTAL_ONLY records and aggregate Portal columns per section
  for (const p of scopedPortal) {
    const secCode = classifyPortalSection(p);
    const sec = ensureSection(secCode);
    const pTaxable = num(p.txval);
    const pIgst = num(p.iamt);
    const pCgst = num(p.camt);
    const pSgst = num(p.samt);
    const pCess = num(p.csamt);
    const pTax = Number((pIgst + pCgst + pSgst + pCess).toFixed(2));
    const rawPTot = num(p.val);
    const pTot =
      secCode === "IMPG" || secCode === "IMPGSEZ" || Math.abs(rawPTot) <= 0.01
        ? Number((pTaxable + pTax).toFixed(2))
        : rawPTot;

    sec.portalCount += 1;
    sec.portalTaxable = Number((sec.portalTaxable + pTaxable).toFixed(2));
    sec.portalIgst = Number((sec.portalIgst + pIgst).toFixed(2));
    sec.portalCgst = Number((sec.portalCgst + pCgst).toFixed(2));
    sec.portalSgst = Number((sec.portalSgst + pSgst).toFixed(2));
    sec.portalCess = Number((sec.portalCess + pCess).toFixed(2));
    sec.portalTaxTotal = Number((sec.portalTaxTotal + pTax).toFixed(2));
    sec.portalInvoiceTotal = Number((sec.portalInvoiceTotal + pTot).toFixed(2));

    if (!matchedPortalIds.has(p.id)) {
      triage.portalOnly += 1;
      rows.push({
        id: `portal_${p.id}`,
        source: "PORTAL",
        bucket: "PORTAL_ONLY",
        section: secCode,
        portalRecordId: p.id,
        voucherNumber: "PORTAL ONLY",
        invoiceNumber: p.inum,
        invoiceDate: p.idt,
        postingPeriod: "",
        portalPeriod: p.ret_period,
        partyName: p.party_name || p.ctin || "Portal Supplier",
        partyGstin: (p.ctin || "").toUpperCase(),
        placeOfSupply: p.pos || "",
        boeNo: p.boe_no || "",
        portCode: p.port_code || "",
        booksTaxable: 0,
        booksTax: 0,
        booksIgst: 0,
        booksCgst: 0,
        booksSgst: 0,
        booksTotal: 0,
        portalTaxable: pTaxable,
        portalTax: pTax,
        portalIgst: pIgst,
        portalCgst: pCgst,
        portalSgst: pSgst,
        portalTotal: pTot,
        varianceTax: Number((-pTax).toFixed(2)),
        mismatchCategory: "ONLY_PORTAL",
        reason:
          secCode === "IMPG" || secCode === "IMPGSEZ"
            ? "Available Only on Portal (BOE No. + Date not found in Import Purchase Books)"
            : secCode === "CDNR" || secCode === "CDNUR" || secCode === "CDNR_RCM"
              ? "Available Only on Portal (GSTIN + Credit/Debit Note No. not found in Books)"
              : "Available Only on Portal (GSTIN + Bill No. not found in Accounting Books)",
        actionHint:
          secCode === "IMPG" || secCode === "IMPGSEZ"
            ? "Verify BOE No. on Import Purchase entry or record the missing BOE voucher."
            : "Click 'Book' to create voucher, check if booked under another invoice no./date, or Reject in IMS if invalid.",
        imsAction: p.ims_action || "PENDING",
      });
    }
  }

  const sections = Array.from(sectionsMap.values()).map((s) => ({
    ...s,
    varianceTaxable: Number((s.booksTaxable - s.portalTaxable).toFixed(2)),
    varianceTax: Number((s.booksTaxTotal - s.portalTaxTotal).toFixed(2)),
  }));

  const totals = sections.reduce(
    (acc, s) => ({
      booksCount: acc.booksCount + s.booksCount,
      booksTaxable: Number((acc.booksTaxable + s.booksTaxable).toFixed(2)),
      booksTax: Number((acc.booksTax + s.booksTaxTotal).toFixed(2)),
      booksTotal: Number((acc.booksTotal + s.booksInvoiceTotal).toFixed(2)),
      portalCount: acc.portalCount + s.portalCount,
      portalTaxable: Number((acc.portalTaxable + s.portalTaxable).toFixed(2)),
      portalTax: Number((acc.portalTax + s.portalTaxTotal).toFixed(2)),
      portalTotal: Number((acc.portalTotal + s.portalInvoiceTotal).toFixed(2)),
      varianceTax: Number((acc.varianceTax + s.varianceTax).toFixed(2)),
    }),
    {
      booksCount: 0,
      booksTaxable: 0,
      booksTax: 0,
      booksTotal: 0,
      portalCount: 0,
      portalTaxable: 0,
      portalTax: 0,
      portalTotal: 0,
      varianceTax: 0,
    }
  );

  // Build overall category breakdown + per-schema-section category counts
  const catAccum = new Map<MismatchCategory, { count: number; taxImpact: number }>();
  const sectionCategoryCounts: Record<string, Partial<Record<MismatchCategory, number>>> = {};
  for (const r of rows) {
    const cur = catAccum.get(r.mismatchCategory) ?? { count: 0, taxImpact: 0 };
    cur.count += 1;
    cur.taxImpact += r.mismatchCategory === "MATCHED" ? 0 : Math.abs(r.varianceTax || r.booksTax || r.portalTax);
    catAccum.set(r.mismatchCategory, cur);
    const sc = sectionCategoryCounts[r.section] ?? {};
    sc[r.mismatchCategory] = (sc[r.mismatchCategory] || 0) + 1;
    sectionCategoryCounts[r.section] = sc;
  }
  const categorySummary: GstReconCategorySummaryRow[] = MISMATCH_CATEGORY_ORDER.map((cat) => {
    const entry = catAccum.get(cat);
    const meta = MISMATCH_CATEGORY_META[cat];
    return {
      category: cat,
      label: meta.label,
      shortLabel: meta.shortLabel,
      count: entry?.count || 0,
      taxImpact: Number((entry?.taxImpact || 0).toFixed(2)),
    };
  });

  return {
    returnType,
    periodLabel: input.periodLabel || "Full Scope",
    totalActiveVouchers: activeVouchers.length,
    excludedCount,
    triage,
    totals,
    sections,
    categorySummary,
    sectionCategoryCounts,
    rows,
  };
}

export interface Gstr9And9cSummary {
  annualTurnoverInr: number;
  gstr9Applicability: string;
  gstr9cApplicability: string;
  gstr9: {
    part2OutwardTaxable: number;
    part2ExportsAndNil: number;
    part2CreditNotesNet: number;
    part2TotalOutputTax: number;
    part3ItcBooksClaimed: number;
    hasPortal2b: boolean;
    part3ItcPortal2bTable8A: number;
    part3ItcDifference8D: number;
    part3ImportIgstBoe: number;
    part3IneligibleItcPartB: number;
    part4NetTaxPayableCash: number;
  };
  gstr9c: {
    auditedFinancialTurnover: number;
    gstr9DeclaredTurnover: number;
    turnoverVarianceTable5R: number;
    auditedBooksTaxTotal: number;
    gstr9TaxDeclared: number;
    taxVarianceTable9R: number;
    auditedBooksItc: number;
    gstr9ClaimedItc: number;
    itcVarianceTable12F: number;
    status: "RECONCILED" | "VARIANCE_DETECTED" | "AWAITING_2B";
  };
}

export function buildGstr9And9cArchitecture(input: {
  vouchers: Voucher[];
  portalRecords: GstPortalRecord[];
  /** Optional GL-side DEBIT_NOTE direction map keyed by voucher.id; defaults to INWARD when absent. */
  debitNoteDirections?: Map<string, "OUTWARD" | "INWARD" | "OTHER">;
}): Gstr9And9cSummary {
  const active = input.vouchers.filter((v) => v.status === "POSTED");
  const dnDirOf = (v: Voucher): "OUTWARD" | "INWARD" | "OTHER" =>
    input.debitNoteDirections?.get(v.id) ?? "INWARD";
  const sales = active.filter((v) => v.voucher_type === "SALES");
  const creditNotes = active.filter((v) => v.voucher_type === "CREDIT_NOTE");
  const outwardDebitNotes = active.filter(
    (v) => v.voucher_type === "DEBIT_NOTE" && dnDirOf(v) === "OUTWARD"
  );
  const purchases = active.filter(
    (v) => v.voucher_type === "PURCHASE" || (v.voucher_type === "EXPENSE" && num(v.gst_amount) > 0)
  );
  const debitNotes = active.filter(
    (v) => v.voucher_type === "DEBIT_NOTE" && dnDirOf(v) === "INWARD"
  );

  const salesTaxable = sales.reduce((s, v) => s + num(v.taxable_amount), 0);
  const outwardDnTaxable = outwardDebitNotes.reduce((s, v) => s + num(v.taxable_amount), 0);
  const cnTaxable = creditNotes.reduce((s, v) => s + num(v.taxable_amount), 0);
  const exportsAndNil = sales
    .filter(
      (v) =>
        /^EXP/i.test(v.gst_return_section || "") ||
        ((v.country_of_residence || "India").trim().toLowerCase() !== "india" &&
          (v.country_of_residence || "").trim().toLowerCase() !== "in" &&
          (v.country_of_residence || "").trim() !== "") ||
        num(v.gst_amount) === 0
    )
    .reduce((s, v) => s + num(v.taxable_amount), 0);

  const outTax =
    sales.reduce((s, v) => s + num(v.gst_amount), 0) +
    outwardDebitNotes.reduce((s, v) => s + num(v.gst_amount), 0) -
    creditNotes.reduce((s, v) => s + num(v.gst_amount), 0);

  const eligiblePurchases = purchases.filter((v) => v.is_eligible_for_itc !== false);
  const ineligiblePurchases = purchases.filter((v) => v.is_eligible_for_itc === false);
  const importBoePurchases = eligiblePurchases.filter(
    (v) => v.is_import || Boolean(v.bill_of_entry_no)
  );

  const eligibleDebitNotes = debitNotes.filter((v) => v.is_eligible_for_itc !== false);
  const itcBooksClaimed =
    eligiblePurchases.reduce((s, v) => s + num(v.gst_amount), 0) -
    eligibleDebitNotes.reduce((s, v) => s + num(v.gst_amount), 0);
  const part3ImportIgstBoe = importBoePurchases.reduce((s, v) => s + num(v.gst_amount), 0);
  const part3IneligibleItcPartB = ineligiblePurchases.reduce((s, v) => s + num(v.gst_amount), 0);

  const portal2bRecords = input.portalRecords.filter((p) => p.return_type === "GSTR2B");
  const hasPortal2b = portal2bRecords.length > 0;
  const part3ItcPortal2bTable8A = hasPortal2b
    ? portal2bRecords.reduce(
        (s, p) => s + num(p.iamt) + num(p.camt) + num(p.samt) + num(p.csamt),
        0
      )
    : 0;

  const part3ItcDifference8D = hasPortal2b
    ? Number((part3ItcPortal2bTable8A - itcBooksClaimed).toFixed(2))
    : 0;
  const netOutTurnover = Number((salesTaxable + outwardDnTaxable - cnTaxable).toFixed(2));

  const gstr9Applicability =
    netOutTurnover > 20000000
      ? "Mandatory (> ₹2 Cr Turnover)"
      : "Optional (<= ₹2 Cr Exemption Threshold)";
  const gstr9cApplicability =
    netOutTurnover > 50000000
      ? "Mandatory Self-Certified (> ₹5 Cr Turnover)"
      : "Optional (<= ₹5 Cr Threshold)";

  const auditedTurnover = netOutTurnover;
  const gstr9Declared = netOutTurnover;
  const auditedTax = Number(outTax.toFixed(2));
  const auditedItc = Number(itcBooksClaimed.toFixed(2));

  return {
    annualTurnoverInr: netOutTurnover,
    gstr9Applicability,
    gstr9cApplicability,
    gstr9: {
      part2OutwardTaxable: Number((salesTaxable + outwardDnTaxable - exportsAndNil).toFixed(2)),
      part2ExportsAndNil: Number(exportsAndNil.toFixed(2)),
      part2CreditNotesNet: Number((-cnTaxable).toFixed(2)),
      part2TotalOutputTax: Number(outTax.toFixed(2)),
      part3ItcBooksClaimed: auditedItc,
      hasPortal2b,
      part3ItcPortal2bTable8A: Number(part3ItcPortal2bTable8A.toFixed(2)),
      part3ItcDifference8D,
      part3ImportIgstBoe: Number(part3ImportIgstBoe.toFixed(2)),
      part3IneligibleItcPartB: Number(part3IneligibleItcPartB.toFixed(2)),
      part4NetTaxPayableCash: Number(Math.max(0, outTax - itcBooksClaimed).toFixed(2)),
    },
    gstr9c: {
      auditedFinancialTurnover: auditedTurnover,
      gstr9DeclaredTurnover: gstr9Declared,
      turnoverVarianceTable5R: Number((auditedTurnover - gstr9Declared).toFixed(2)),
      auditedBooksTaxTotal: auditedTax,
      gstr9TaxDeclared: auditedTax,
      taxVarianceTable9R: 0,
      auditedBooksItc: auditedItc,
      gstr9ClaimedItc: auditedItc,
      itcVarianceTable12F: hasPortal2b ? Math.abs(part3ItcDifference8D) : 0,
      status: !hasPortal2b
        ? "AWAITING_2B"
        : Math.abs(part3ItcDifference8D) <= 1
          ? "RECONCILED"
          : "VARIANCE_DETECTED",
    },
  };
}

