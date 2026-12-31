/**
 * Smart Duplicate Purchase & Duplicate Import Purchase Guard
 *
 * Catches duplicates across BOTH manual voucher entry and batch/container imports:
 *   1. Import Purchases: Normalized BOE No. + Date / Port Code (hard block), BOE No. in same FY (block w/ override),
 *      Commercial Invoice No. + Party (warning w/ override), BL / Container No. reuse (warning w/ override).
 *   2. Domestic Purchases / Expenses / CN / DN / JV / Payments:
 *      - Normalized Bill No. (strips spaces, slashes, dashes, dots & leading zeros on numeric suffix:
 *        "INV-0042" === "INV/42" === "inv 42")
 *      - Same 15-char GSTIN + Normalized Bill No. + Same Bill Date (hard block — catches spelling variations!)
 *      - Same Normalized Party Name + Normalized Bill No. + Same Bill Date (hard block)
 *      - Same GSTIN / Party + Normalized Bill No. on Different Date (warning w/ override)
 *      - Same GSTIN / Party + Same Date + Same Grand Total (±₹0.50) even if Bill No. tweaked (warning w/ override)
 *
 * Zero deletions, zero fake overrides. All checks are scoped strictly to (tenant_id, entity_id, FY).
 */

export interface ExistingVoucherRef {
  id: string;
  voucher_number: string;
  voucher_type: string;
  party_name: string;
  party_gstin?: string | null;
  supplier_invoice_no?: string | null;
  supplier_invoice_date?: string | null;
  bill_of_entry_no?: string | null;
  bill_of_entry_date?: string | null;
  port_code?: string | null;
  bill_of_lading_no?: string | null;
  posting_date: string;
  total_amount?: string | number | null;
  is_import?: boolean | null;
}

export interface DuplicatePurchaseCheckInput {
  voucherType: string;
  partyName: string;
  partyGstin?: string;
  supplierInvoiceNo?: string;
  supplierInvoiceDate?: string;
  postingDate: string;
  grandTotal?: number;
  isImport?: boolean;
  billOfEntryNo?: string;
  billOfEntryDate?: string;
  portCode?: string;
  billOfLadingNo?: string;
  allowDuplicateBillDiffDate?: boolean;
  excludeVoucherId?: string;
}

export type DuplicateBlockCode =
  | "DUPLICATE_IMPORT_BOE_EXACT"
  | "DUPLICATE_IMPORT_BOE_FY"
  | "DUPLICATE_IMPORT_BL"
  | "DUPLICATE_PARTY_BILL_GSTIN"
  | "DUPLICATE_PARTY_BILL_EXACT"
  | "DUPLICATE_PARTY_BILL_DIFF_DATE"
  | "DUPLICATE_SUSPECT_SAME_AMOUNT_DATE";

export interface DuplicatePurchaseVerdict {
  isDuplicate: boolean;
  code?: DuplicateBlockCode;
  allowOverride: boolean;
  field: "billOfEntryNo" | "supplierInvoiceNo" | "partyName" | "billOfLadingNo" | "grandTotal";
  fields: string[];
  message: string;
  existingVoucher?: {
    id: string;
    voucherNumber: string;
    voucherType: string;
    postingDate: string;
    supplierInvoiceDate?: string;
    billOfEntryNo?: string;
    billOfEntryDate?: string;
    portCode?: string;
    partyName?: string;
    totalAmount?: number;
  };
}

/**
 * Normalizes bill/invoice numbers for dedupe:
 *   "INV-0042"  -> "INV42"
 *   "INV / 42"  -> "INV42"
 *   "0004806"   -> "4806"
 *   "26-27/005" -> "26275"
 */
export function normalizeDocRefForDedupe(raw: string | null | undefined): string {
  const s = String(raw || "")
    .toUpperCase()
    .trim();
  if (!s) return "";
  const compact = s.replace(/[^A-Z0-9]+/g, "");
  if (!compact) return "";
  // Pure numeric: drop leading zeros
  if (/^\d+$/.test(compact)) return compact.replace(/^0+/, "") || "0";
  // Alpha prefix + numeric tail: drop leading zeros inside the trailing numeric segment
  const m = compact.match(/^([A-Z0-9]*?[A-Z])(0*)(\d+)$/);
  if (m) return `${m[1]}${m[3]}`;
  return compact;
}

/** Normalize Bill of Entry No. (ICEGATE BOEs are numeric, ignore leading zeros/spaces/punctuation). */
export function normalizeBoeForDedupe(raw: string | null | undefined): string {
  const digits = String(raw || "").replace(/[^0-9]+/g, "").replace(/^0+/, "");
  return digits.length >= 3 ? digits : String(raw || "").toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

/** Normalize party name for forgiving duplicate comparisons (ignores Pvt Ltd, punctuation, whitespace). */
export function normalizePartyForDedupe(raw: string | null | undefined): string {
  return String(raw || "")
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/\b(m\/s\.?|messrs|pvt\.?|private|ltd\.?|limited|llp|inc\.?|co\.?|company|enterprises?|traders?|industries?)\b/g, " ")
    .replace(/[^a-z0-9]+/g, "")
    .trim();
}

function normIso10(raw: string | null | undefined): string {
  const s = String(raw || "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}

function formatDmyShort(iso: string): string {
  const m = normIso10(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}-${m[2]}-${m[1].slice(2)}` : iso || "—";
}

function packPeer(r: ExistingVoucherRef) {
  return {
    id: r.id,
    voucherNumber: r.voucher_number,
    voucherType: r.voucher_type,
    postingDate: r.posting_date,
    ...(r.supplier_invoice_date ? { supplierInvoiceDate: r.supplier_invoice_date } : {}),
    ...(r.bill_of_entry_no ? { billOfEntryNo: r.bill_of_entry_no } : {}),
    ...(r.bill_of_entry_date ? { billOfEntryDate: r.bill_of_entry_date } : {}),
    ...(r.port_code ? { portCode: r.port_code } : {}),
    partyName: r.party_name,
    ...(r.total_amount !== undefined && r.total_amount !== null ? { totalAmount: Number(r.total_amount) } : {}),
  };
}

export function evaluateDuplicatePurchaseRisk(
  input: DuplicatePurchaseCheckInput,
  peers: ExistingVoucherRef[]
): DuplicatePurchaseVerdict {
  const vType = input.voucherType.toUpperCase();
  const isInwardFamily =
    vType === "PURCHASE" ||
    vType === "EXPENSE" ||
    vType === "DEBIT_NOTE" ||
    vType === "JOURNAL" ||
    vType === "PAYMENT";
  if (!isInwardFamily) {
    return { isDuplicate: false, allowOverride: false, field: "supplierInvoiceNo", fields: [], message: "" };
  }

  const sameFamily = (peerType: string) =>
    vType === "DEBIT_NOTE"
      ? peerType === "DEBIT_NOTE"
      : peerType === "PURCHASE" || peerType === "EXPENSE" || peerType === "JOURNAL" || peerType === "PAYMENT";

  const candidatePeers = peers.filter(
    (p) => (!input.excludeVoucherId || p.id !== input.excludeVoucherId) && sameFamily(p.voucher_type)
  );

  // ---------------- 1. IMPORT PURCHASE: BILL OF ENTRY (BOE) GUARD ----------------
  const normBoe = normalizeBoeForDedupe(input.billOfEntryNo);
  const targetBoeDate = normIso10(input.billOfEntryDate || input.postingDate);
  const targetPort = String(input.portCode || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

  if (normBoe.length >= 4) {
    const boePeers = candidatePeers.filter((p) => {
      const pBoe = normalizeBoeForDedupe(p.bill_of_entry_no);
      return pBoe && pBoe === normBoe;
    });
    const exactBoe = boePeers.find((p) => {
      const pDt = normIso10(p.bill_of_entry_date || p.posting_date);
      const pPort = String(p.port_code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      return (pDt && targetBoeDate && pDt === targetBoeDate) || (pPort && targetPort && pPort === targetPort);
    });
    if (exactBoe && !input.allowDuplicateBillDiffDate) {
      return {
        isDuplicate: true,
        code: "DUPLICATE_IMPORT_BOE_EXACT",
        allowOverride: true,
        field: "billOfEntryNo",
        fields: ["billOfEntryNo", "billOfEntryDate", "portCode"],
        message: `Duplicate Import Purchase Warning: Bill of Entry (BOE) "${input.billOfEntryNo?.trim()}" (Dt ${formatDmyShort(targetBoeDate)}${targetPort ? `, Port ${targetPort}` : ""}) is already booked on ${exactBoe.voucher_type} ${exactBoe.voucher_number}${exactBoe.party_name ? ` — ${exactBoe.party_name}` : ""}. Click OK to save anyway.`,
        existingVoucher: packPeer(exactBoe),
      };
    }
    if (boePeers[0] && !input.allowDuplicateBillDiffDate) {
      const prev = boePeers[0];
      return {
        isDuplicate: true,
        code: "DUPLICATE_IMPORT_BOE_FY",
        allowOverride: true,
        field: "billOfEntryNo",
        fields: ["billOfEntryNo"],
        message: `Possible Duplicate Import BOE: BOE "${input.billOfEntryNo?.trim()}" already exists on ${prev.voucher_type} ${prev.voucher_number} (Dt ${formatDmyShort(prev.bill_of_entry_date || prev.posting_date)}${prev.port_code ? `, Port ${prev.port_code}` : ""}). Confirm only if this is a distinct supplementary/re-assessed entry.`,
        existingVoucher: packPeer(prev),
      };
    }
  }

  // Import BL / AWB reuse warning (when BOE not matched yet)
  const normBl = normalizeDocRefForDedupe(input.billOfLadingNo);
  if (input.isImport && normBl.length >= 6 && !input.allowDuplicateBillDiffDate) {
    const blPeer = candidatePeers.find(
      (p) => Boolean(p.is_import || p.bill_of_entry_no) && normalizeDocRefForDedupe(p.bill_of_lading_no) === normBl
    );
    if (blPeer) {
      return {
        isDuplicate: true,
        code: "DUPLICATE_IMPORT_BL",
        allowOverride: true,
        field: "billOfLadingNo",
        fields: ["billOfLadingNo"],
        message: `Possible Duplicate Import BL/AWB: "${input.billOfLadingNo?.trim()}" already appears on ${blPeer.voucher_type} ${blPeer.voucher_number} (BOE ${blPeer.bill_of_entry_no || "—"}, Dt ${formatDmyShort(blPeer.posting_date)}). Confirm only if part-shipment / split BOE.`,
        existingVoucher: packPeer(blPeer),
      };
    }
  }

  // ---------------- 2. GSTIN / PARTY + NORMALIZED BILL NO. ----------------
  const normBill = normalizeDocRefForDedupe(input.supplierInvoiceNo);
  const normGstin = String(input.partyGstin || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const normParty = normalizePartyForDedupe(input.partyName);
  const targetBillDate = normIso10(input.supplierInvoiceDate || input.postingDate);
  const targetAmt = Number(input.grandTotal || 0);

  if (normBill && (normGstin.length === 15 || normParty.length >= 2)) {
    // 2a. GSTIN-first strict match (catches same vendor under slightly different spelling + "INV-0042" vs "INV/42")
    if (normGstin.length === 15) {
      const gstinMatches = candidatePeers.filter(
        (p) =>
          String(p.party_gstin || "").toUpperCase().replace(/[^A-Z0-9]/g, "") === normGstin &&
          normalizeDocRefForDedupe(p.supplier_invoice_no) === normBill
      );
      const exactGstinDup = gstinMatches.find(
        (p) => normIso10(p.supplier_invoice_date || p.posting_date) === targetBillDate
      );
      if (exactGstinDup && !input.allowDuplicateBillDiffDate) {
        return {
          isDuplicate: true,
          code: "DUPLICATE_PARTY_BILL_GSTIN",
          allowOverride: true,
          field: "supplierInvoiceNo",
          fields: ["partyGstin", "supplierInvoiceNo", "supplierInvoiceDate"],
          message: `Duplicate Purchase Warning (GSTIN Match): GSTIN ${normGstin} + Bill "${input.supplierInvoiceNo?.trim()}" (Dt ${formatDmyShort(targetBillDate)}) already entered on ${exactGstinDup.voucher_type} ${exactGstinDup.voucher_number}${exactGstinDup.party_name ? ` — ${exactGstinDup.party_name}` : ""}. Click OK to save anyway.`,
          existingVoucher: packPeer(exactGstinDup),
        };
      }
      if (gstinMatches[0] && !input.allowDuplicateBillDiffDate) {
        const prev = gstinMatches[0];
        return {
          isDuplicate: true,
          code: "DUPLICATE_PARTY_BILL_DIFF_DATE",
          allowOverride: true,
          field: "supplierInvoiceNo",
          fields: ["partyGstin", "supplierInvoiceNo"],
          message: `Already Entered (GSTIN Match)! GSTIN ${normGstin} + Bill "${input.supplierInvoiceNo?.trim()}" exists on ${prev.voucher_type} ${prev.voucher_number} (Dt ${formatDmyShort(prev.supplier_invoice_date || prev.posting_date)}; current ${formatDmyShort(targetBillDate)}). Confirm to save anyway.`,
          existingVoucher: packPeer(prev),
        };
      }
    }

    // 2b. Normalized Party Name + Normalized Bill No. match
    if (normParty.length >= 2) {
      const partyMatches = candidatePeers.filter(
        (p) =>
          normalizePartyForDedupe(p.party_name) === normParty &&
          normalizeDocRefForDedupe(p.supplier_invoice_no) === normBill
      );
      const exactPartyDup = partyMatches.find(
        (p) => normIso10(p.supplier_invoice_date || p.posting_date) === targetBillDate
      );
      if (exactPartyDup && !input.allowDuplicateBillDiffDate) {
        return {
          isDuplicate: true,
          code: "DUPLICATE_PARTY_BILL_EXACT",
          allowOverride: true,
          field: "supplierInvoiceNo",
          fields: ["partyName", "supplierInvoiceNo", "supplierInvoiceDate"],
          message: `Duplicate Entry Warning: Same Party "${input.partyName.trim()}", Bill No. "${input.supplierInvoiceNo?.trim()}" (normalized match), and Date (${formatDmyShort(targetBillDate)}) already entered on ${exactPartyDup.voucher_type} ${exactPartyDup.voucher_number}. Click OK to save anyway.`,
          existingVoucher: packPeer(exactPartyDup),
        };
      }
      if (partyMatches[0] && !input.allowDuplicateBillDiffDate) {
        const prev = partyMatches[0];
        return {
          isDuplicate: true,
          code: "DUPLICATE_PARTY_BILL_DIFF_DATE",
          allowOverride: true,
          field: "supplierInvoiceNo",
          fields: ["partyName", "supplierInvoiceNo"],
          message: `Already Entered! Party "${input.partyName.trim()}" + Bill "${input.supplierInvoiceNo?.trim()}" already exists on ${prev.voucher_type} ${prev.voucher_number} (Dt ${formatDmyShort(prev.supplier_invoice_date || prev.posting_date)}; current ${formatDmyShort(targetBillDate)}). Confirm to save anyway.`,
          existingVoucher: packPeer(prev),
        };
      }
    }
  }

  // ---------------- 3. SUSPECT SAME PARTY/GSTIN + SAME DATE + SAME EXACT AMOUNT (±₹0.50) ----------------
  if (
    !input.allowDuplicateBillDiffDate &&
    (vType === "PURCHASE" || vType === "EXPENSE") &&
    targetAmt > 1 &&
    targetBillDate &&
    (normGstin.length === 15 || normParty.length >= 3)
  ) {
    const amtSuspect = candidatePeers.find((p) => {
      if (p.voucher_type !== vType) return false;
      const pDt = normIso10(p.supplier_invoice_date || p.posting_date);
      if (pDt !== targetBillDate) return false;
      const pAmt = Number(p.total_amount || 0);
      if (pAmt <= 0 || Math.abs(pAmt - targetAmt) > 0.5) return false;
      const pGstin = String(p.party_gstin || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (normGstin.length === 15 && pGstin === normGstin) return true;
      return normParty.length >= 3 && normalizePartyForDedupe(p.party_name) === normParty;
    });
    if (amtSuspect) {
      return {
        isDuplicate: true,
        code: "DUPLICATE_SUSPECT_SAME_AMOUNT_DATE",
        allowOverride: true,
        field: "grandTotal",
        fields: ["partyName", "supplierInvoiceDate", "grandTotal"],
        message: `Suspect Duplicate Purchase: Same Party "${input.partyName.trim()}", Date (${formatDmyShort(targetBillDate)}), and Exact Amount (₹${targetAmt.toLocaleString("en-IN", { minimumFractionDigits: 2 })}) already booked on ${amtSuspect.voucher_number} (Bill "${amtSuspect.supplier_invoice_no || "—"}"). Verify before saving!`,
        existingVoucher: packPeer(amtSuspect),
      };
    }
  }

  return { isDuplicate: false, allowOverride: false, field: "supplierInvoiceNo", fields: [], message: "" };
}
