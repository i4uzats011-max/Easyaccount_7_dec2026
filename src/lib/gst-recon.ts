import type { GstPortalRecord, PartyProfile, Voucher } from "@/db/schema";
import { GST_STATE_CODES, verifyGstinChecksum } from "./gstin-utils";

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
  reason: string;
  actionHint?: string;
  imsAction: string;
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

function classifyOutwardSection(v: Voucher, ownStateCode: string): string {
  const explicit = (v.gst_return_section || "").trim().toUpperCase();
  if (explicit === "EXPWP" || explicit === "EXPWOP" || explicit === "EXP") return "EXP";
  if (explicit) return explicit;
  const g = (v.party_gstin || "").trim().toUpperCase();
  if (v.voucher_type === "CREDIT_NOTE" || v.voucher_type === "DEBIT_NOTE") {
    return g ? "CDNR" : "CDNUR";
  }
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
  if (num(v.gst_amount) === 0 && num(v.taxable_amount) > 0) return "NIL";
  return "B2CS";
}

function classifyInwardSection(v: Voucher): string {
  if (v.gst_return_section) return v.gst_return_section;
  if (v.is_import || Boolean(v.bill_of_entry_no)) return "IMPG";
  if (v.is_eligible_for_itc === false) return "PARTB_REVERSAL";
  if (v.voucher_type === "DEBIT_NOTE") {
    return (v.party_gstin || "").trim() ? "CDNR" : "CDNUR";
  }
  if (v.is_rcm) return "RCM";
  if ((v.gst_registration_type || "").toUpperCase().includes("ISD")) return "ISD";
  return "B2B";
}

function sectionMeta(returnType: GstReturnKind, code: string): { title: string; part: "PART_A" | "PART_B" | "SUMMARY" } {
  if (returnType === "GSTR1" || returnType === "GSTR1A") {
    switch (code) {
      case "B2B": return { title: "B2B Invoices — 4A, 4B, 6B, 6C", part: "PART_A" };
      case "B2CL": return { title: "B2C (Large) Invoices — 5A", part: "PART_A" };
      case "B2CS": return { title: "B2C (Small) Invoices — 7", part: "PART_A" };
      case "EXP": return { title: "Exports Invoices — 6A", part: "PART_A" };
      case "CDNR": return { title: "Credit / Debit Notes (Reg.) — 9B", part: "PART_A" };
      case "CDNUR": return { title: "Credit / Debit Notes (Unreg.) — 9B", part: "PART_A" };
      case "NIL": return { title: "Nil Rated / Exempt / Non-GST — 8", part: "PART_A" };
      default: return { title: code, part: "PART_A" };
    }
  }
  switch (code) {
    case "B2B": return { title: "Part A — All Other ITC (B2B Supplies)", part: "PART_A" };
    case "ISD": return { title: "Part A — Inward Supplies from ISD", part: "PART_A" };
    case "RCM": return { title: "Part A — Inward Supplies Liable for RCM", part: "PART_A" };
    case "IMPG": return { title: "Part A — Import of Goods (Bill of Entry)", part: "PART_A" };
    case "IMPGSEZ": return { title: "Part A — Import from SEZ Unit / Developer", part: "PART_A" };
    case "CDNR": return { title: "Part A / B — Credit / Debit Notes (Suppliers)", part: "PART_A" };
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
  const activeVouchers = scopedVouchers.filter((v) => v.status === "POSTED");
  const excludedCount = scopedVouchers.length - activeVouchers.length;

  // Build section accumulator
  const sectionOrder = isOutward
    ? ["B2B", "B2CL", "B2CS", "EXP", "CDNR", "CDNUR", "NIL"]
    : ["B2B", "IMPG", "IMPGSEZ", "RCM", "ISD", "CDNR", "PARTB_REVERSAL"];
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

  // Index Portal records for the active return type
  const scopedPortal = portalRecords.filter(
    (p) => p.return_type === returnType || (returnType === "GSTR2B" && p.return_type === "IMS")
  );
  const portalByComposite = new Map<string, GstPortalRecord[]>();
  const matchedPortalIds = new Set<string>();

  for (const p of scopedPortal) {
    const ctin = (p.ctin || "").trim().toUpperCase();
    const isImpP = p.section === "IMPG" || p.section === "IMPGSEZ";
    const key =
      isImpP && (p.boe_no || p.inum)
        ? `BOE:${normalizeInvKey(p.boe_no || p.inum)}`
        : p.section === "CDNR" || p.section === "CDNUR"
          ? `CDN:${ctin}:${normalizeInvKey(p.inum)}`
          : `${ctin}:${normalizeInvKey(p.inum)}`;
    const bucket = portalByComposite.get(key) || [];
    bucket.push(p);
    portalByComposite.set(key, bucket);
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
    const secCode = vIsOutward
      ? classifyOutwardSection(v, ownStateCode)
      : classifyInwardSection(v);
    const sec = ensureSection(secCode);

    const isImportRow = secCode === "IMPG" || secCode === "IMPGSEZ" || Boolean(v.is_import || v.bill_of_entry_no);
    const glFallback = !isImportRow && num(v.gst_amount) === 0 ? glTaxSplits?.get(v.id) : undefined;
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
    // Import Purchase & GL-recovered vouchers enforce Taxable + GST = Invoice Total for reconciliation
    const bTot = isImportRow || glFallback ? Number((txval + bTax).toFixed(2)) : num(v.total_amount) * sign;

    sec.booksCount += 1;
    sec.booksTaxable = Number((sec.booksTaxable + txval).toFixed(2));
    sec.booksIgst = Number((sec.booksIgst + bIgst).toFixed(2));
    sec.booksCgst = Number((sec.booksCgst + bCgst).toFixed(2));
    sec.booksSgst = Number((sec.booksSgst + bSgst).toFixed(2));
    sec.booksCess = Number((sec.booksCess + bCess).toFixed(2));
    sec.booksTaxTotal = Number((sec.booksTaxTotal + bTax).toFixed(2));
    sec.booksInvoiceTotal = Number((sec.booksInvoiceTotal + bTot).toFixed(2));

    const invNo = (v.supplier_invoice_no || v.voucher_number).trim();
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
        : secCode === "CDNR" || secCode === "CDNUR"
          ? `CDN:${g}:${normalizeInvKey(invNo)}`
          : `${g}:${normalizeInvKey(invNo)}`;
    const portalCandidates = portalByComposite.get(lookupKey) || [];
    const matchedPortal =
      portalCandidates.find((p) => !matchedPortalIds.has(p.id) && (toMmYyyy(p.ret_period || "") || p.ret_period || "") === postingPeriod) ||
      portalCandidates.find((p) => !matchedPortalIds.has(p.id));

    let bucket: ReconBucket = "BOOKS_ONLY";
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
      pTot = isImportRow || Math.abs(rawPTot) <= 0.01 ? Number((pTaxable + pTax).toFixed(2)) : rawPTot;
      portalPeriod = toMmYyyy(matchedPortal.ret_period || "") || matchedPortal.ret_period || portalPeriod;

      const diffTaxable = Math.abs(Math.abs(txval) - Math.abs(pTaxable));
      const diffTax = Math.abs(Math.abs(bTax) - Math.abs(pTax));
      const diffIgst = Math.abs(Math.abs(bIgst) - Math.abs(pIgst));
      const diffCgst = Math.abs(Math.abs(bCgst) - Math.abs(pCgst));
      const diffSgst = Math.abs(Math.abs(bSgst) - Math.abs(pSgst));
      const headSwap =
        (Math.abs(bIgst) > 1 && Math.abs(pCgst + pSgst) > 1 && Math.abs(pIgst) <= 1) ||
        (Math.abs(bCgst + bSgst) > 1 && Math.abs(pIgst) > 1 && Math.abs(pCgst + pSgst) <= 1);
      const signedDispTaxDiff = (Math.abs(bTax) - Math.abs(pTax)).toFixed(2);
      const signedDispTaxableDiff = (Math.abs(txval) - Math.abs(pTaxable)).toFixed(2);

      if (uncertainReason) {
        bucket = "UNCERTAIN";
        actionHint = "Click Fix to update BOE No., GSTIN, or Place of Supply (or mark Excluded).";
      } else if (hasMasterConflict) {
        bucket = "MASTER_CONFLICT";
        reason = `Voucher GSTIN (${g}) mismatches Party Master (${masterGstin})`;
        actionHint = "Update Party Master GSTIN or correct GSTIN on this voucher.";
      } else if (portalPeriod && postingPeriod && portalPeriod !== postingPeriod) {
        bucket = "PERIOD_MISMATCH";
        reason = `Books period ${postingPeriod} vs Portal period ${portalPeriod}`;
        actionHint = `Shift Effective Date to ${portalPeriod} (or reconcile/claim ITC in the portal return month).`;
      } else if (diffTaxable <= 1 && diffTax <= 1 && !headSwap) {
        bucket = "RECONCILED";
        reason = isImportRow
          ? "Exact Match (Import Taxable + GST = Invoice)"
          : glFallback
            ? "Exact Match (Recovered from GL Tax Lines)"
            : "Exact Match";
      } else {
        bucket = "MISMATCHED";
        const headParts: string[] = [];
        if (headSwap) headParts.push("IGST vs CGST+SGST head mismatch (check Place of Supply)");
        if (diffIgst > 1) headParts.push(`IGST diff ₹${(Math.abs(bIgst) - Math.abs(pIgst)).toFixed(2)}`);
        if (diffCgst > 1) headParts.push(`CGST diff ₹${(Math.abs(bCgst) - Math.abs(pCgst)).toFixed(2)}`);
        if (diffSgst > 1) headParts.push(`SGST diff ₹${(Math.abs(bSgst) - Math.abs(pSgst)).toFixed(2)}`);
        reason = `Tax diff ₹${signedDispTaxDiff} | Taxable diff ₹${signedDispTaxableDiff}${headParts.length ? ` (${headParts.join(", ")})` : ""}`;
        actionHint = headSwap
          ? "Correct Place of Supply (intra vs inter-state) on voucher or ask supplier to amend."
          : Math.abs(diffTax) <= 10 && Math.abs(diffTaxable) <= 10
            ? "Minor rounding/discount variance — verify invoice or adjust rounding on voucher."
            : "Check invoice value/credit note in books vs portal; ask supplier to amend in GSTR-1A or Reject in IMS.";
      }
    } else if (uncertainReason) {
      bucket = "UNCERTAIN";
      actionHint = "Click Fix to enter missing BOE No., valid GSTIN, or Place of Supply (or mark Excluded).";
    } else if (hasMasterConflict) {
      bucket = "MASTER_CONFLICT";
      reason = `Voucher GSTIN (${g}) mismatches Party Master (${masterGstin})`;
      actionHint = "Align GSTIN between Party Master and voucher so portal matching succeeds.";
    } else {
      bucket = "BOOKS_ONLY";
      if (scopedPortal.length === 0) {
        reason = "Awaiting Portal Sync (no portal data loaded for this period)";
        actionHint = "Run 'Import API' or 'Import JSON' for this period (for GSTR-2B, start from Aug 2020).";
      } else if (!g && !v.is_import) {
        reason = "Missing Party GSTIN — cannot match against B2B portal records";
        actionHint = "Add supplier/customer GSTIN on voucher if B2B, or confirm it is Unregistered/B2CS.";
      } else if (v.is_import) {
        reason = `Import BOE ${v.bill_of_entry_no || "—"} not found in Portal IMPG records`;
        actionHint = "Verify BOE No./Date & Port Code, and check ICEGATE/GSTR-2B IMPG tab.";
      } else {
        reason = "Not found on GST Portal (supplier has not filed or invoice no. differs)";
        actionHint = "Verify supplier invoice no./FY format & GSTIN, or ask supplier to file/amend in GSTR-1.";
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
      invoiceDate: v.supplier_invoice_date || v.posting_date,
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
      reason,
      actionHint,
      imsAction: matchedPortal?.ims_action || "PENDING",
    });
  }

  // Add unmatched PORTAL_ONLY records and aggregate Portal columns per section
  for (const p of scopedPortal) {
    const secCode = p.section || "B2B";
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
        reason: "Present on GST Portal, missing in Accounting Books",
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

  return {
    returnType,
    periodLabel: input.periodLabel || "Full Scope",
    totalActiveVouchers: activeVouchers.length,
    excludedCount,
    triage,
    totals,
    sections,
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

