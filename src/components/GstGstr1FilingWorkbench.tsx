"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Layers,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import type { Voucher } from "@/db/schema";
import { csvSafeCell } from "@/lib/csv-safe";
import { verifyGstinChecksum } from "@/lib/gstin-utils";
import { detectDocSequenceGaps } from "@/lib/gst-summary-recon";

export type OutwardFilingMode = "GSTR1" | "IFF" | "GSTR1A";

interface HsnSummaryItem {
  hsn: string;
  supplyClass: string;
  count: number;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
}

interface GstGstr1FilingWorkbenchProps {
  mode: OutwardFilingMode;
  gstin: string;
  retPeriod: string;
  periodLabel: string;
  /** ALL entity vouchers in period (including CANCELLED / DRAFT / EXCLUDED so nothing is hidden!). */
  allPeriodVouchers: Voucher[];
  /** Posted sales vouchers included in period */
  salesVouchers: Voucher[];
  /** Posted outward credit/debit note & amendment vouchers */
  amendmentVouchers: Voucher[];
  hsnSummary: HsnSummaryItem[];
  iffMode: boolean;
  onToggleIffMode: (next: boolean) => void;
  jsonPayload: Record<string, unknown>;
  busy: boolean;
  onDownloadJson: (filename: string, payload: unknown) => void;
  onCallGsp: (action: string, extra?: Record<string, unknown>) => Promise<unknown>;
  onOpenInStudio?: (voucherId: string) => void;
}

type MissingIssueCode =
  | "EXCLUDED_FLAG"
  | "NON_POSTED"
  | "INVALID_GSTIN"
  | "MISSING_POS"
  | "MISSING_EXPORT_SB"
  | "MISSING_CDN_GSTIN"
  | "DUPLICATE_INV"
  | "ZERO_OR_NEG"
  | "SERIAL_GAP";

interface PreFilingIssue {
  id: string;
  severity: "BLOCKER" | "WARNING" | "INFO";
  code: MissingIssueCode;
  badge: string;
  voucherId?: string;
  voucherNumber: string;
  voucherType: string;
  date: string;
  partyName: string;
  partyGstin: string;
  taxable: number;
  gst: number;
  excludedFromJson: boolean;
  reason: string;
  fixHint: string;
}

interface TableBucket {
  code: string;
  title: string;
  vouchers: Voucher[];
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
}

function fmt(n: number) {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function r2(n: number) {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

function isExportVoucher(v: Voucher): boolean {
  const sec = (v.gst_return_section || "").toUpperCase();
  if (sec === "EXPWP" || sec === "EXPWOP" || sec === "EXP") return true;
  const country = (v.country_of_residence || "").trim().toLowerCase();
  if (country && country !== "india" && country !== "in") return true;
  return (v.gst_registration_type || "").toLowerCase().includes("export");
}

function isOutwardType(v: Voucher): boolean {
  if (v.voucher_type === "SALES" || v.voucher_type === "CREDIT_NOTE") return true;
  if (v.voucher_type === "DEBIT_NOTE") {
    const dir = (v as { note_direction?: string }).note_direction;
    return dir === "OUTWARD";
  }
  return false;
}

function isGstr1aCandidate(v: Voucher): boolean {
  const sec = (v.gst_return_section || "").toUpperCase();
  if (sec.includes("1A") || sec.includes("AMEND")) return true;
  if (v.voucher_type === "CREDIT_NOTE" || (v.voucher_type === "DEBIT_NOTE" && isOutwardType(v))) return true;
  return /1a|amend|revised|supplement/i.test(`${v.voucher_number || ""} ${v.narration || ""}`);
}

export function GstGstr1FilingWorkbench({
  mode,
  gstin,
  retPeriod,
  periodLabel,
  allPeriodVouchers,
  salesVouchers,
  amendmentVouchers,
  hsnSummary,
  iffMode,
  onToggleIffMode,
  jsonPayload,
  busy,
  onDownloadJson,
  onCallGsp,
  onOpenInStudio,
}: GstGstr1FilingWorkbenchProps) {
  const [expandedTable, setExpandedTable] = useState<string | null>(null);
  const [showOnlyExcluded, setShowOnlyExcluded] = useState(false);
  const [selected1aIds, setSelected1aIds] = useState<Set<string>>(() => new Set());
  const [evcOtp, setEvcOtp] = useState("");

  const ownState = (gstin || "").trim().slice(0, 2);

  // Build strict Pre-Filing Missing / Excluded / Error Bills Audit across ALL outward bills in period
  const preFilingAudit = useMemo(() => {
    const outwardAll = allPeriodVouchers.filter(isOutwardType);
    const activeOutward = outwardAll.filter((v) => v.status === "POSTED" && (v.gst_return_section || "").toUpperCase() !== "EXCLUDED");
    const issues: PreFilingIssue[] = [];

    const invCountMap = new Map<string, number>();
    for (const v of activeOutward) {
      const k = (v.voucher_number || "").trim().toUpperCase();
      if (k) invCountMap.set(k, (invCountMap.get(k) || 0) + 1);
    }

    for (const v of outwardAll) {
      const dateStr = (v.posting_date || v.supplier_invoice_date || "").slice(0, 10);
      const tx = r2(Number(v.taxable_amount || 0));
      const tax = r2(Number(v.gst_amount || 0));
      const partyG = (v.party_gstin || "").trim().toUpperCase();
      const sec = (v.gst_return_section || "").toUpperCase();
      const isExp = isExportVoucher(v);
      const isNote = v.voucher_type === "CREDIT_NOTE" || v.voucher_type === "DEBIT_NOTE";
      const isIffDropped = (mode === "IFF" || iffMode) && !isExp && partyG.length !== 15;

      // 1) Non-POSTED status (Draft / Cancelled)
      if (v.status && v.status !== "POSTED") {
        issues.push({
          id: `st_${v.id}`,
          severity: v.status === "CANCELLED" ? "INFO" : "BLOCKER",
          code: "NON_POSTED",
          badge: v.status === "CANCELLED" ? "Cancelled" : `Status: ${v.status}`,
          voucherId: v.id,
          voucherNumber: v.voucher_number,
          voucherType: v.voucher_type,
          date: dateStr,
          partyName: v.party_name || "Cash / Counter",
          partyGstin: partyG,
          taxable: tx,
          gst: tax,
          excludedFromJson: true,
          reason: v.status === "CANCELLED" ? "Excluded from tax tables; still reported as Cancelled in Table 13 (Docs Issued)." : `Voucher is ${v.status} — not posted, so skipped from GSTR-1/1A JSON.`,
          fixHint: v.status === "CANCELLED" ? "Verify cancelled serial count in Table 13." : "Post or delete this draft before filing.",
        });
        continue;
      }

      // 2) Explicitly Excluded flag
      if (sec === "EXCLUDED") {
        issues.push({
          id: `ex_${v.id}`,
          severity: "BLOCKER",
          code: "EXCLUDED_FLAG",
          badge: "Excluded from JSON",
          voucherId: v.id,
          voucherNumber: v.voucher_number,
          voucherType: v.voucher_type,
          date: dateStr,
          partyName: v.party_name || "Cash / Counter",
          partyGstin: partyG,
          taxable: tx,
          gst: tax,
          excludedFromJson: true,
          reason: "Voucher is tagged gst_return_section = EXCLUDED, so it is dropped from the filing JSON.",
          fixHint: "Alter voucher to restore its GST return section if taxable/reportable.",
        });
        continue;
      }

      // 3) IFF mode skips B2C / Export
      if (isIffDropped) {
        issues.push({
          id: `iff_${v.id}`,
          severity: "INFO",
          code: "EXCLUDED_FLAG",
          badge: "Skipped (IFF B2B Only)",
          voucherId: v.id,
          voucherNumber: v.voucher_number,
          voucherType: v.voucher_type,
          date: dateStr,
          partyName: v.party_name || "Cash / Counter",
          partyGstin: partyG,
          taxable: tx,
          gst: tax,
          excludedFromJson: true,
          reason: "IFF (QRMP Month 1/2) accepts B2B invoices & CDNR only — B2C/Exports report in quarterly GSTR-1.",
          fixHint: "Switch off IFF mode to include in full GSTR-1.",
        });
      }

      // 4) Duplicate voucher number
      const k = (v.voucher_number || "").trim().toUpperCase();
      if (k && (invCountMap.get(k) || 0) > 1) {
        issues.push({
          id: `dup_${v.id}`,
          severity: "BLOCKER",
          code: "DUPLICATE_INV",
          badge: "Duplicate Inv #",
          voucherId: v.id,
          voucherNumber: v.voucher_number,
          voucherType: v.voucher_type,
          date: dateStr,
          partyName: v.party_name || "Cash / Counter",
          partyGstin: partyG,
          taxable: tx,
          gst: tax,
          excludedFromJson: false,
          reason: "GSTN portal rejects duplicate invoice numbers in the same financial year.",
          fixHint: "Rename duplicate voucher number in Alter mode.",
        });
      }

      // 5) Invalid GSTIN checksum / length
      if (partyG && !isExp && (partyG.length !== 15 || !verifyGstinChecksum(partyG))) {
        issues.push({
          id: `gstin_${v.id}`,
          severity: "BLOCKER",
          code: "INVALID_GSTIN",
          badge: "Invalid GSTIN",
          voucherId: v.id,
          voucherNumber: v.voucher_number,
          voucherType: v.voucher_type,
          date: dateStr,
          partyName: v.party_name || "Party",
          partyGstin: partyG,
          taxable: tx,
          gst: tax,
          excludedFromJson: partyG.length !== 15,
          reason: `GSTIN "${partyG}" fails 15-char format/checksum — cannot enter Table 4A B2B cleanly.`,
          fixHint: "Fix customer GSTIN in Party Master / Alter voucher.",
        });
      }

      // 6) Export missing Shipping Bill No / Port Code / Date
      if (isExp) {
        const sbNo = (v.shipping_bill_no || v.bill_of_lading_no || v.bill_of_entry_no || "").trim();
        const port = (v.port_code || "").trim();
        if (!sbNo || !port) {
          issues.push({
            id: `sb_${v.id}`,
            severity: "WARNING",
            code: "MISSING_EXPORT_SB",
            badge: "Export SB / Port Missing",
            voucherId: v.id,
            voucherNumber: v.voucher_number,
            voucherType: v.voucher_type,
            date: dateStr,
            partyName: v.party_name || "Foreign Buyer",
            partyGstin: partyG || "URP",
            taxable: tx,
            gst: tax,
            excludedFromJson: false,
            reason: `Missing ${!sbNo ? "Shipping Bill No." : ""}${!sbNo && !port ? " & " : ""}${!port ? "Port Code" : ""} for Table 6A Export.`,
            fixHint: "Enter valid 6-char Port Code (e.g. INDEL4) & Shipping Bill No. before filing Table 6A.",
          });
        }
      }

      // 7) Credit / Debit Note without GSTIN (routed to Table 9B-UR CDNUR)
      if (isNote && partyG.length !== 15 && !isExp) {
        issues.push({
          id: `cdn_${v.id}`,
          severity: "INFO",
          code: "MISSING_CDN_GSTIN",
          badge: "Routed to CDNUR (9B-UR)",
          voucherId: v.id,
          voucherNumber: v.voucher_number,
          voucherType: v.voucher_type,
          date: dateStr,
          partyName: v.party_name || "Unregistered Party",
          partyGstin: partyG || "NONE",
          taxable: tx,
          gst: tax,
          excludedFromJson: false,
          reason: "Unregistered Credit/Debit Note lacks 15-char GSTIN — automatically placed into Table 9B-UR (CDNUR) instead of 9B (CDNR).",
          fixHint: "Add customer GSTIN if this note belongs to a registered B2B party (9B CDNR).",
        });
      }

      // 8) Missing Place of Supply
      const pos = String(v.place_of_supply || "").trim();
      if (!isExp && !pos && !partyG) {
        issues.push({
          id: `pos_${v.id}`,
          severity: "WARNING",
          code: "MISSING_POS",
          badge: "Missing POS",
          voucherId: v.id,
          voucherNumber: v.voucher_number,
          voucherType: v.voucher_type,
          date: dateStr,
          partyName: v.party_name || "Counter Sale",
          partyGstin: "URP",
          taxable: tx,
          gst: tax,
          excludedFromJson: false,
          reason: "B2C voucher has no Place of Supply state code (defaulting to company home state).",
          fixHint: "Confirm buyer state so IGST/CGST+SGST & Table 7 B2CS POS are accurate.",
        });
      }

      // 9) Zero or negative value
      if (tx <= 0) {
        issues.push({
          id: `zero_${v.id}`,
          severity: "WARNING",
          code: "ZERO_OR_NEG",
          badge: tx < 0 ? "Negative Value" : "Zero Taxable",
          voucherId: v.id,
          voucherNumber: v.voucher_number,
          voucherType: v.voucher_type,
          date: dateStr,
          partyName: v.party_name || "Party",
          partyGstin: partyG,
          taxable: tx,
          gst: tax,
          excludedFromJson: false,
          reason: "Voucher taxable amount is ₹0 or negative — check if it should be a Credit Note or Nil-rated entry.",
          fixHint: "Review line items in Alter mode.",
        });
      }
    }

    // 10) Serial Number Gaps in Sales series
    const seqAudit = detectDocSequenceGaps(outwardAll.filter((v) => v.voucher_type === "SALES").map((v) => v.voucher_number));
    if (seqAudit.missingGapsCount > 0) {
      issues.push({
        id: "seq_gap_sales",
        severity: "WARNING",
        code: "SERIAL_GAP",
        badge: `${seqAudit.missingGapsCount} Serial Gap(s)`,
        voucherNumber: seqAudit.missingGapsSample.slice(0, 6).join(", ") + (seqAudit.missingGapsCount > 6 ? "…" : ""),
        voucherType: "SALES SERIES",
        date: "—",
        partyName: "Missing Invoice Numbers in Series",
        partyGstin: "—",
        taxable: 0,
        gst: 0,
        excludedFromJson: true,
        reason: `${seqAudit.missingGapsCount} invoice serial number(s) are missing between min and max in Table 13 Documents Issued.`,
        fixHint: "Check if those bills were deleted, kept in Draft, or issued outside ERP!",
      });
    }

    // Compute Books Active Total vs Filing JSON Total Guard
    let booksNetTaxable = 0;
    let booksNetGst = 0;
    for (const v of activeOutward) {
      const sign = v.voucher_type === "CREDIT_NOTE" ? -1 : 1;
      booksNetTaxable += sign * Number(v.taxable_amount || 0);
      booksNetGst += sign * Number(v.gst_amount || 0);
    }

    const sumJson = (payload: Record<string, unknown>) => {
      let tx = 0;
      let gx = 0;
      const b2b = Array.isArray(payload.b2b) ? (payload.b2b as Array<{ inv?: Array<{ itms?: Array<{ itm_det?: Record<string, number> }> }> }>) : [];
      for (const p of b2b) {
        for (const inv of p.inv || []) {
          for (const it of inv.itms || []) {
            const d = it.itm_det || {};
            tx += Number(d.txval || 0);
            gx += Number(d.iamt || 0) + Number(d.camt || 0) + Number(d.samt || 0) + Number(d.csamt || 0);
          }
        }
      }
      const b2cl = Array.isArray(payload.b2cl) ? (payload.b2cl as Array<{ inv?: Array<{ itms?: Array<{ itm_det?: Record<string, number> }> }> }>) : [];
      for (const p of b2cl) {
        for (const inv of p.inv || []) {
          for (const it of inv.itms || []) {
            const d = it.itm_det || {};
            tx += Number(d.txval || 0);
            gx += Number(d.iamt || 0) + Number(d.csamt || 0);
          }
        }
      }
      const b2cs = Array.isArray(payload.b2cs) ? (payload.b2cs as Array<Record<string, number>>) : [];
      for (const row of b2cs) {
        tx += Number(row.txval || 0);
        gx += Number(row.iamt || 0) + Number(row.camt || 0) + Number(row.samt || 0) + Number(row.csamt || 0);
      }
      const exp = Array.isArray(payload.exp) ? (payload.exp as Array<{ inv?: Array<{ itms?: Array<Record<string, number>> }> }>) : [];
      for (const g of exp) {
        for (const inv of g.inv || []) {
          for (const d of inv.itms || []) {
            tx += Number(d.txval || 0);
            gx += Number(d.iamt || 0) + Number(d.csamt || 0);
          }
        }
      }
      const cdnr = Array.isArray(payload.cdnr) ? (payload.cdnr as Array<{ nt?: Array<{ ntty?: string; itms?: Array<{ itm_det?: Record<string, number> }> }> }>) : [];
      for (const p of cdnr) {
        for (const nt of p.nt || []) {
          const sign = nt.ntty === "C" ? -1 : 1;
          for (const it of nt.itms || []) {
            const d = it.itm_det || {};
            tx += sign * Number(d.txval || 0);
            gx += sign * (Number(d.iamt || 0) + Number(d.camt || 0) + Number(d.samt || 0) + Number(d.csamt || 0));
          }
        }
      }
      const cdnur = Array.isArray(payload.cdnur) ? (payload.cdnur as Array<{ ntty?: string; itms?: Array<{ itm_det?: Record<string, number> }> }>) : [];
      for (const nt of cdnur) {
        const sign = nt.ntty === "C" ? -1 : 1;
        for (const it of nt.itms || []) {
          const d = it.itm_det || {};
          tx += sign * Number(d.txval || 0);
          gx += sign * (Number(d.iamt || 0) + Number(d.camt || 0) + Number(d.samt || 0) + Number(d.csamt || 0));
        }
      }
      const nilObj = payload.nil && typeof payload.nil === "object" ? (payload.nil as { inv?: Array<Record<string, number>> }) : null;
      for (const row of nilObj?.inv || []) {
        tx += Number(row.nil_amt || 0) + Number(row.expt_amt || 0) + Number(row.ngsup_amt || 0);
      }
      return { tx: r2(tx), gx: r2(gx) };
    };

    const jsonTotals = sumJson(jsonPayload);
    const diffTx = r2(booksNetTaxable - jsonTotals.tx);
    const diffGx = r2(booksNetGst - jsonTotals.gx);

    const blockerCount = issues.filter((i) => i.severity === "BLOCKER").length;
    const warningCount = issues.filter((i) => i.severity === "WARNING").length;
    const excludedCount = issues.filter((i) => i.excludedFromJson && i.code !== "SERIAL_GAP").length;

    return {
      issues,
      blockerCount,
      warningCount,
      excludedCount,
      booksNetTaxable: r2(booksNetTaxable),
      booksNetGst: r2(booksNetGst),
      jsonTaxable: jsonTotals.tx,
      jsonGst: jsonTotals.gx,
      diffTx,
      diffGx,
      serialGaps: seqAudit.missingGapsCount,
    };
  }, [allPeriodVouchers, jsonPayload, mode, iffMode]);

  // Official GSTN sequential ALL-18 table-by-table buckets for Filing Preview
  const tableBuckets = useMemo<TableBucket[]>(() => {
    const map = new Map<string, TableBucket>();
    const def = (code: string, title: string): TableBucket => {
      if (!map.has(code)) map.set(code, { code, title, vouchers: [], taxable: 0, igst: 0, cgst: 0, sgst: 0 });
      return map.get(code)!;
    };
    def("4A", "4A — B2B Supplies (Regular Taxable)");
    def("4B", "4B — B2B Supplies (Reverse Charge / RCM)");
    def("5", "5 — B2C (Large) Inter-State Invoices");
    def("6A", "6A — Exports (With / Without Payment of Tax)");
    def("6B", "6B — Supplies to SEZ Units / Developers (SEWP / SEWOP)");
    def("6C", "6C — Deemed Exports (DE)");
    def("7", "7 — B2C (Others / Small) Consolidated");
    def("8", "8 — Nil Rated, Exempted & Non-GST Supplies");
    def("9A", "9A — Amended B2B / B2CL / Export Invoices (B2BA / B2CLA / EXPA)");
    def("9B", "9B — Credit / Debit Notes (Registered — CDNR)");
    def("9B_UR", "9B-UR — Credit / Debit Notes (Unregistered — CDNUR)");
    def("9C", "9C — Amended Credit / Debit Notes (CDNRA / CDNURA)");
    def("10", "10 — Amended B2C (Others) (B2CSA)");
    def("11A", "11A — Tax Liability on Advances Received (AT)");
    def("11B", "11B — Adjustment of Advances (TXPD)");
    def("14_15", "14 / 15 — Supplies Through E-Commerce Operators (ECO / Sec 9(5))");

    const add = (code: string, v: Voucher) => {
      const b = map.get(code)!;
      b.vouchers.push(v);
      b.taxable = r2(b.taxable + Number(v.taxable_amount || 0));
      b.igst = r2(b.igst + Number(v.igst_amount || 0));
      b.cgst = r2(b.cgst + Number(v.cgst_amount || 0));
      b.sgst = r2(b.sgst + Number(v.sgst_amount || 0));
    };

    for (const v of salesVouchers) {
      const sec = (v.gst_return_section || "").toUpperCase();
      if (sec === "EXCLUDED") continue;
      if (sec === "SEZWP" || sec === "SEZWOP" || sec === "SEZ") {
        add("6B", v);
        continue;
      }
      if (sec === "DE" || sec === "DEEMED") {
        add("6C", v);
        continue;
      }
      if (sec === "B2BA" || sec === "B2CLA" || sec === "EXPA" || /amend/i.test(sec)) {
        add("9A", v);
        continue;
      }
      if (sec === "B2CSA") {
        add("10", v);
        continue;
      }
      if (sec === "AT") {
        add("11A", v);
        continue;
      }
      if (sec === "TXPD") {
        add("11B", v);
        continue;
      }
      if (sec === "ECO" || sec === "SUPECO" || sec === "ECOM") {
        add("14_15", v);
        continue;
      }
      if (isExportVoucher(v)) {
        add("6A", v);
        continue;
      }
      const g = (v.party_gstin || "").trim().toUpperCase();
      if (g.length === 15) {
        add(v.is_rcm ? "4B" : "4A", v);
        continue;
      }
      const tx = Number(v.taxable_amount || 0);
      const gst = Number(v.gst_amount || 0);
      if (gst === 0 && tx > 0 && /NIL|EXEMPT|NON/i.test(sec)) {
        add("8", v);
        continue;
      }
      const pos = String(v.place_of_supply || "").trim().slice(0, 2);
      const threshold = (v.posting_date || "") < "2024-11-01" ? 250000 : 100000;
      if (ownState && pos && ownState !== pos && Number(v.total_amount || 0) > threshold) {
        add("5", v);
      } else {
        add("7", v);
      }
    }

    for (const n of allPeriodVouchers) {
      if (n.status !== "POSTED") continue;
      const sec = (n.gst_return_section || "").toUpperCase();
      if (sec === "EXCLUDED") continue;
      if (n.voucher_type !== "CREDIT_NOTE" && !(n.voucher_type === "DEBIT_NOTE" && isOutwardType(n))) continue;
      if (sec === "CDNRA" || sec === "CDNURA" || /amend/i.test(sec)) {
        add("9C", n);
        continue;
      }
      const g = (n.party_gstin || "").trim().toUpperCase();
      add(g.length === 15 ? "9B" : "9B_UR", n);
    }

    return Array.from(map.values());
  }, [salesVouchers, allPeriodVouchers, ownState]);

  // GSTR-1A dedicated amendment candidates + user-selected extra bills
  const gstr1aPool = useMemo(() => {
    const candidates = allPeriodVouchers.filter((v) => v.status === "POSTED" && isOutwardType(v) && isGstr1aCandidate(v));
    const extras = allPeriodVouchers.filter((v) => v.status === "POSTED" && isOutwardType(v) && selected1aIds.has(v.id) && !candidates.some((c) => c.id === v.id));
    return [...candidates, ...extras];
  }, [allPeriodVouchers, selected1aIds]);

  const gstr1aJson = useMemo(() => {
    const toPortalDate = (iso: string) => {
      const d = (iso || "").slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split("-").reverse().join("-") : d;
    };
    const b2b: Array<Record<string, unknown>> = [];
    const b2cl: Array<Record<string, unknown>> = [];
    const b2cs: Array<Record<string, unknown>> = [];
    const exp: Array<Record<string, unknown>> = [];
    const cdnr: Array<Record<string, unknown>> = [];
    const cdnur: Array<Record<string, unknown>> = [];
    let deltaTx = 0;
    let deltaGst = 0;
    for (const v of gstr1aPool) {
      const g = (v.party_gstin || "").trim().toUpperCase();
      const tx = r2(Number(v.taxable_amount || 0));
      const gst = r2(Number(v.gst_amount || 0));
      const sign = v.voucher_type === "CREDIT_NOTE" ? -1 : 1;
      deltaTx += sign * tx;
      deltaGst += sign * gst;
      const pos = String(v.place_of_supply || "").trim().slice(0, 2) || g.slice(0, 2) || ownState || "07";
      const rt = tx > 0 ? Math.round((gst / tx) * 100) : 0;
      const isInter = Number(v.igst_amount || 0) > 0 || Boolean(ownState && pos !== ownState);
      const itmDet = isInter
        ? { rt, txval: tx, iamt: Number(v.igst_amount || gst), csamt: Number(v.cess_amount || 0) }
        : { rt, txval: tx, camt: Number(v.cgst_amount || r2(gst / 2)), samt: Number(v.sgst_amount || r2(gst - r2(gst / 2))), csamt: Number(v.cess_amount || 0) };
      if (v.voucher_type === "CREDIT_NOTE" || v.voucher_type === "DEBIT_NOTE") {
        const ntObj = { nt_num: v.voucher_number, nt_dt: toPortalDate(v.posting_date), ntty: v.voucher_type === "CREDIT_NOTE" ? "C" : "D", val: r2(Number(v.total_amount || 0)), pos, rchrg: v.is_rcm ? "Y" : "N", inv_typ: "R", itms: [{ num: 1, itm_det: itmDet }] };
        if (g.length === 15) cdnr.push({ ctin: g, nt: [ntObj] });
        else cdnur.push({ typ: isInter ? "B2CL" : "EXPWOP", ...ntObj });
      } else if (isExportVoucher(v)) {
        exp.push({ exp_typ: gst > 0 ? "WPAY" : "WOPAY", inv: [{ inum: v.voucher_number, idt: toPortalDate(v.posting_date), val: r2(Number(v.total_amount || 0)), sbpcode: (v.port_code || "").toUpperCase(), sbnum: v.shipping_bill_no || v.voucher_number, sbdt: toPortalDate(v.posting_date), itms: [{ txval: tx, rt: gst > 0 ? rt : 0, iamt: gst, csamt: 0 }] }] });
      } else if (g.length === 15) {
        b2b.push({ ctin: g, inv: [{ inum: v.voucher_number, idt: toPortalDate(v.posting_date), val: r2(Number(v.total_amount || 0)), pos, rchrg: v.is_rcm ? "Y" : "N", inv_typ: "R", itms: [{ num: 1, itm_det: itmDet }] }] });
      } else if (isInter && Number(v.total_amount || 0) > ((v.posting_date || "") < "2024-11-01" ? 250000 : 100000)) {
        b2cl.push({ pos, inv: [{ inum: v.voucher_number, idt: toPortalDate(v.posting_date), val: r2(Number(v.total_amount || 0)), itms: [{ num: 1, itm_det: itmDet }] }] });
      } else {
        b2cs.push({ sply_ty: isInter ? "INTER" : "INTRA", pos, ...itmDet });
      }
    }
    return {
      payload: {
        gstin,
        fp: retPeriod,
        version: "GST3.2",
        form: "GSTR1A",
        ...(b2b.length > 0 ? { b2b } : {}),
        ...(b2cl.length > 0 ? { b2cl } : {}),
        ...(b2cs.length > 0 ? { b2cs } : {}),
        ...(exp.length > 0 ? { exp } : {}),
        ...(cdnr.length > 0 ? { cdnr } : {}),
        ...(cdnur.length > 0 ? { cdnur } : {}),
        ...(hsnSummary.length > 0 ? { hsn: { data: hsnSummary } } : {}),
      },
      deltaTx: r2(deltaTx),
      deltaGst: r2(deltaGst),
    };
  }, [gstr1aPool, gstin, retPeriod, ownState, hsnSummary]);

  const visibleIssues = showOnlyExcluded ? preFilingAudit.issues.filter((i) => i.excludedFromJson) : preFilingAudit.issues;

  const exportIssuesCsv = () => {
    const lines = [
      ["Severity", "Code", "Issue", "Excluded From JSON?", "Voucher #", "Type", "Date", "Party", "GSTIN", "Taxable ₹", "GST ₹", "Reason", "Fix Hint"],
      ...preFilingAudit.issues.map((i) => [
        i.severity,
        i.code,
        i.badge,
        i.excludedFromJson ? "YES" : "NO",
        i.voucherNumber,
        i.voucherType,
        i.date,
        i.partyName,
        i.partyGstin,
        i.taxable,
        i.gst,
        i.reason,
        i.fixHint,
      ]),
    ];
    const blob = new Blob([lines.map((row) => row.map(csvSafeCell).join(",")).join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `GSTR1_Missing_Bills_Audit_${gstin || "CO"}_${retPeriod}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSave = () => {
    const action = mode === "GSTR1A" ? "gstr1a_save" : "gstr1_save";
    const payload = mode === "GSTR1A" ? gstr1aJson.payload : jsonPayload;
    if (mode !== "GSTR1A" && (preFilingAudit.blockerCount > 0 || Math.abs(preFilingAudit.diffTx) > 1)) {
      if (typeof window !== "undefined" && !window.confirm(`⚠ Pre-Filing Audit flagged ${preFilingAudit.blockerCount} blocker issue(s) and Books vs JSON diff ₹${fmt(preFilingAudit.diffTx)}. Continue saving ${mode} to Portal API?`)) {
        return;
      }
    }
    void onCallGsp(action, { payload, iffMode: mode === "IFF" || iffMode });
  };

  const handleFile = () => {
    if (mode === "GSTR1A") {
      if (typeof window !== "undefined" && !window.confirm(`File statutory GSTR-1A for ${retPeriod} (${gstr1aPool.length} amendment rows, Net 3B Delta ₹${fmt(gstr1aJson.deltaGst)})?`)) return;
      void onCallGsp("gstr1a_file", { evcOtp, summary: gstr1aJson.payload });
      return;
    }
    if (typeof window !== "undefined" && !window.confirm(`File statutory ${mode} for ${retPeriod}? (${preFilingAudit.blockerCount} blocker issue(s) flagged above — confirm all bills included before filing!)`)) return;
    void onCallGsp("gstr1_file", { payload: jsonPayload, evcOtp, iffMode: mode === "IFF" || iffMode });
  };

  const hasDiff = Math.abs(preFilingAudit.diffTx) > 1 || Math.abs(preFilingAudit.diffGx) > 1;

  return (
    <div className="space-y-4 text-xs">
      {/* ==================== TOP HEADER & 4-STEP FILING BAR ==================== */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <span>
                {mode === "GSTR1A"
                  ? `GSTR-1A Outward Amendments Filing (${retPeriod})`
                  : mode === "IFF" || iffMode
                    ? `GSTR-1 IFF Optional B2B Filing — QRMP (${retPeriod})`
                    : `GSTR-1 Outward Supplies Filing Workbench (${retPeriod})`}
              </span>
              {preFilingAudit.blockerCount === 0 && !hasDiff ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 border border-emerald-300 px-2.5 py-0.5 text-[10px] font-bold text-emerald-900">
                  <ShieldCheck className="h-3 w-3" /> Ready to File
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 border border-rose-300 px-2.5 py-0.5 text-[10px] font-bold text-rose-900">
                  <ShieldAlert className="h-3 w-3" /> {preFilingAudit.blockerCount} Blocker(s) · {preFilingAudit.warningCount} Warning(s)
                </span>
              )}
            </h3>
            <p className="text-[11px] text-slate-500">
              Period: <strong>{periodLabel}</strong> • {salesVouchers.length} Sales • {amendmentVouchers.length} CN/DN/Amendments • Zero-Miss Guard compares ERP Books vs generated GST3.2 JSON before filing
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {mode !== "GSTR1A" && (
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-semibold cursor-pointer">
                <input type="checkbox" checked={iffMode || mode === "IFF"} onChange={(e) => onToggleIffMode(e.target.checked)} /> IFF B2B Mode
              </label>
            )}
            <button
              type="button"
              onClick={() =>
                onDownloadJson(
                  `${mode}_${gstin || "CO"}_${retPeriod}.json`,
                  mode === "GSTR1A" ? gstr1aJson.payload : jsonPayload
                )
              }
              className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-3 py-1.5 font-bold text-white"
            >
              <Download className="h-3.5 w-3.5" /> Download {mode} JSON
            </button>
          </div>
        </div>

        {/* 4-Step Workflow Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 text-[10.5px]">
          <div className={`rounded-lg border px-2.5 py-1.5 ${preFilingAudit.blockerCount === 0 && !hasDiff ? "border-emerald-300 bg-emerald-50" : "border-rose-300 bg-rose-50"}`}>
            <div className="font-bold uppercase text-[9.5px] text-slate-600">Step 1 · Pre-Filing Audit</div>
            <div className="font-bold text-slate-900">{preFilingAudit.excludedCount} Excluded • {preFilingAudit.blockerCount} Error(s)</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5">
            <div className="font-bold uppercase text-[9.5px] text-slate-600">Step 2 · Tables 4A→13</div>
            <div className="font-mono font-bold text-slate-900">{tableBuckets.reduce((s, b) => s + b.vouchers.length, 0)} Docs • {hsnSummary.length} HSN</div>
          </div>
          <div className={`rounded-lg border px-2.5 py-1.5 ${!hasDiff ? "border-emerald-300 bg-emerald-50" : "border-amber-300 bg-amber-50"}`}>
            <div className="font-bold uppercase text-[9.5px] text-slate-600">Step 3 · JSON Coverage</div>
            <div className="font-mono font-bold text-slate-900">
              {mode === "GSTR1A"
                ? `Δ GST ₹${fmt(gstr1aJson.deltaGst)}`
                : !hasDiff
                  ? `100% Matched (₹0.00 diff)`
                  : `Diff ₹${fmt(preFilingAudit.diffTx)}!`}
            </div>
          </div>
          <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1.5">
            <div className="font-bold uppercase text-[9.5px] text-indigo-800">Step 4 · Save &amp; File</div>
            <div className="font-semibold text-indigo-950">Push API → EVC OTP</div>
          </div>
        </div>
      </div>

      {/* ==================== DEDICATED TOP REPORT: MISSING / EXCLUDED / ERROR BILLS ==================== */}
      <div className={`rounded-xl border-2 overflow-hidden shadow-sm ${preFilingAudit.issues.length === 0 && !hasDiff ? "border-emerald-300 bg-emerald-50/40" : "border-rose-300 bg-white"}`}>
        <div className={`px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 ${preFilingAudit.issues.length === 0 && !hasDiff ? "bg-emerald-700 text-white" : "bg-rose-700 text-white"}`}>
          <div className="flex items-center gap-2">
            {preFilingAudit.issues.length === 0 && !hasDiff ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
            <div>
              <div className="font-bold text-xs">
                {preFilingAudit.issues.length === 0 && !hasDiff
                  ? "✓ Zero Bills Missed — 100% Outward Bills Ready & Included in Filing JSON"
                  : `⚠ Missing / Unincluded / Error Bills Report (${preFilingAudit.issues.length} Flag(s) — Review Before Filing!)`}
              </div>
              <div className="text-[10px] opacity-90 font-mono">
                ERP Active Net Taxable: ₹{fmt(preFilingAudit.booksNetTaxable)} (GST ₹{fmt(preFilingAudit.booksNetGst)}) vs Filing JSON: ₹{fmt(preFilingAudit.jsonTaxable)} (GST ₹{fmt(preFilingAudit.jsonGst)}) • Diff: ₹{fmt(preFilingAudit.diffTx)} / GST Δ ₹{fmt(preFilingAudit.diffGx)}
              </div>
            </div>
          </div>
          {preFilingAudit.issues.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowOnlyExcluded((v) => !v)}
                className={`rounded px-2.5 py-1 text-[10px] font-bold border ${showOnlyExcluded ? "bg-white text-rose-800 border-white" : "bg-white/15 text-white border-white/30 hover:bg-white/25"}`}
              >
                {showOnlyExcluded ? `Showing Excluded Only (${preFilingAudit.excludedCount})` : `Filter Excluded Only (${preFilingAudit.excludedCount})`}
              </button>
              <button
                type="button"
                onClick={exportIssuesCsv}
                className="inline-flex items-center gap-1 rounded bg-white text-rose-800 hover:bg-rose-50 px-2.5 py-1 text-[10px] font-bold"
              >
                <Download className="h-3 w-3" /> Export Missing Bills CSV
              </button>
            </div>
          )}
        </div>

        {preFilingAudit.issues.length > 0 && (
          <div className="overflow-x-auto max-h-72">
            <table className="w-full text-[11px] text-left">
              <thead className="bg-rose-50 text-rose-950 uppercase text-[9.5px] border-b border-rose-200 sticky top-0">
                <tr>
                  <th className="px-2.5 py-2">Issue</th>
                  <th className="px-2.5 py-2">Voucher # / Date</th>
                  <th className="px-2.5 py-2">Party / GSTIN</th>
                  <th className="px-2 py-2 text-right">Taxable ₹</th>
                  <th className="px-2 py-2 text-right">GST ₹</th>
                  <th className="px-2.5 py-2">Why Missed / Error</th>
                  <th className="px-2.5 py-2 text-center">Fix</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rose-100">
                {visibleIssues.length === 0 ? (
                  <tr><td colSpan={7} className="px-3 py-4 text-center text-slate-500">No bills excluded under this filter.</td></tr>
                ) : (
                  visibleIssues.map((iss) => (
                    <tr key={iss.id} className={iss.severity === "BLOCKER" ? "bg-rose-50/40 hover:bg-rose-50" : iss.severity === "WARNING" ? "bg-amber-50/40 hover:bg-amber-50" : "hover:bg-slate-50"}>
                      <td className="px-2.5 py-1.5 whitespace-nowrap">
                        <span className={`rounded-full px-2 py-0.5 text-[9.5px] font-bold border ${
                          iss.severity === "BLOCKER"
                            ? "bg-rose-100 text-rose-900 border-rose-300"
                            : iss.severity === "WARNING"
                              ? "bg-amber-100 text-amber-950 border-amber-300"
                              : "bg-slate-100 text-slate-700 border-slate-300"
                        }`}>
                          {iss.badge}
                        </span>
                      </td>
                      <td className="px-2.5 py-1.5 font-mono whitespace-nowrap">
                        <div className="font-bold text-slate-900">{iss.voucherNumber}</div>
                        <div className="text-[9.5px] text-slate-500">{iss.date} • {iss.voucherType}</div>
                      </td>
                      <td className="px-2.5 py-1.5">
                        <div className="font-semibold text-slate-900 truncate max-w-[180px]">{iss.partyName}</div>
                        <div className="font-mono text-[9.5px] text-slate-500">{iss.partyGstin || "—"}</div>
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">₹{fmt(iss.taxable)}</td>
                      <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">₹{fmt(iss.gst)}</td>
                      <td className="px-2.5 py-1.5">
                        <div className="text-slate-900 font-medium">{iss.reason}</div>
                        <div className="text-[9.5px] text-sky-800 italic">{iss.fixHint}</div>
                      </td>
                      <td className="px-2.5 py-1.5 text-center whitespace-nowrap">
                        {iss.voucherId && onOpenInStudio ? (
                          <button
                            type="button"
                            onClick={() => onOpenInStudio(iss.voucherId!)}
                            className="inline-flex items-center gap-0.5 rounded bg-[#4c3cce] hover:bg-[#3f31b8] px-2 py-1 text-[10px] font-bold text-white"
                          >
                            Alter <ExternalLink className="h-2.5 w-2.5" />
                          </button>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ==================== GSTR-1A AMENDMENT BUILDER (ONLY IN GSTR1A MODE) ==================== */}
      {mode === "GSTR1A" ? (
        <div className="bg-white border border-indigo-200 rounded-xl shadow-sm overflow-hidden">
          <div className="bg-[#1c1f2e] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-xs">GSTR-1A Amendment Queue (Auto-Tagged CN/DN/1A + Select Late Bills)</div>
              <div className="text-[10px] text-indigo-200">
                Included in GSTR-1A JSON: <strong>{gstr1aPool.length}</strong> document(s) • Net Taxable Δ <strong>₹{fmt(gstr1aJson.deltaTx)}</strong> • Net GSTR-3B Liability Δ <strong>₹{fmt(gstr1aJson.deltaGst)}</strong>
              </div>
            </div>
          </div>
          <div className="overflow-x-auto max-h-80">
            <table className="w-full text-[11px] text-left">
              <thead className="bg-slate-100 text-[9.5px] uppercase text-slate-600 border-b border-slate-300 sticky top-0">
                <tr>
                  <th className="px-2.5 py-2 w-10 text-center">In 1A</th>
                  <th className="px-2.5 py-2">Voucher #</th>
                  <th className="px-2.5 py-2">Type / Tag</th>
                  <th className="px-2.5 py-2">Party &amp; GSTIN</th>
                  <th className="px-2.5 py-2 text-right">Taxable ₹</th>
                  <th className="px-2.5 py-2 text-right">GST ₹</th>
                  <th className="px-2.5 py-2 text-center">Alter</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {allPeriodVouchers
                  .filter((v) => v.status === "POSTED" && isOutwardType(v))
                  .map((v) => {
                    const autoTagged = isGstr1aCandidate(v);
                    const checked = autoTagged || selected1aIds.has(v.id);
                    return (
                      <tr key={v.id} className={checked ? "bg-indigo-50/40" : "hover:bg-slate-50"}>
                        <td className="px-2.5 py-1.5 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={autoTagged}
                            onChange={(e) =>
                              setSelected1aIds((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(v.id);
                                else next.delete(v.id);
                                return next;
                              })
                            }
                          />
                        </td>
                        <td className="px-2.5 py-1.5 font-mono font-bold text-slate-900">{v.voucher_number}</td>
                        <td className="px-2.5 py-1.5">
                          <span className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold ${autoTagged ? "bg-indigo-100 text-[#4c3cce]" : "bg-slate-100 text-slate-600"}`}>
                            {v.voucher_type}{autoTagged ? " · 1A" : ""}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5">
                          <div className="font-semibold text-slate-900">{v.party_name || "Cash / Counter"}</div>
                          <div className="font-mono text-[9.5px] text-slate-500">{v.party_gstin || "URP"}</div>
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono">₹{fmt(Number(v.taxable_amount || 0))}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono">₹{fmt(Number(v.gst_amount || 0))}</td>
                        <td className="px-2.5 py-1.5 text-center">
                          {onOpenInStudio ? (
                            <button type="button" onClick={() => onOpenInStudio(v.id)} className="text-[#4c3cce] font-bold hover:underline">Alter</button>
                          ) : "—"}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* ==================== TABLE-BY-TABLE GSTR-1 PREVIEW (4A -> 13) ==================== */
        <div className="bg-white border border-slate-300 rounded-xl shadow-sm overflow-hidden">
          <div className="bg-[#1c1f2e] text-white px-4 py-2 flex items-center justify-between">
            <span className="font-bold text-xs">Official Table-by-Table GSTR-1 Filing Preview (All 18 Tables: 4A → 15)</span>
            <span className="text-[10px] text-indigo-200">Click any table row to inspect exact invoices included</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[11px] text-left">
              <thead className="bg-slate-100 text-[9.5px] uppercase text-slate-600 border-b border-slate-300">
                <tr>
                  <th className="px-3 py-2">GSTN Table</th>
                  <th className="px-2.5 py-2 text-right">Docs</th>
                  <th className="px-2.5 py-2 text-right">Taxable ₹</th>
                  <th className="px-2.5 py-2 text-right">IGST ₹</th>
                  <th className="px-2.5 py-2 text-right">CGST ₹</th>
                  <th className="px-2.5 py-2 text-right">SGST ₹</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {tableBuckets.map((b) => {
                  const isOpen = expandedTable === b.code;
                  return (
                    <tr key={b.code} className="align-top">
                      <td colSpan={6} className="p-0">
                        <button
                          type="button"
                          onClick={() => setExpandedTable(isOpen ? null : b.code)}
                          className={`w-full grid grid-cols-[1fr_70px_110px_100px_100px_100px] items-center px-3 py-2 text-left transition hover:bg-indigo-50/50 ${b.vouchers.length === 0 ? "opacity-55" : ""}`}
                        >
                          <span className="font-bold text-slate-900 flex items-center gap-1.5">
                            {isOpen ? <ChevronDown className="h-3.5 w-3.5 text-[#4c3cce]" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-400" />}
                            <Layers className="h-3.5 w-3.5 text-[#4c3cce]" />
                            {b.title}
                          </span>
                          <span className="text-right font-mono font-bold text-slate-900">{b.vouchers.length}</span>
                          <span className="text-right font-mono text-slate-900">₹{fmt(b.taxable)}</span>
                          <span className="text-right font-mono text-slate-700">₹{fmt(b.igst)}</span>
                          <span className="text-right font-mono text-slate-700">₹{fmt(b.cgst)}</span>
                          <span className="text-right font-mono text-slate-700">₹{fmt(b.sgst)}</span>
                        </button>
                        {isOpen && b.vouchers.length > 0 && (
                          <div className="bg-slate-50 border-t border-slate-200 px-4 py-2 overflow-x-auto">
                            <table className="w-full text-[10.5px] font-mono">
                              <thead className="text-[9px] uppercase text-slate-500 border-b border-slate-200">
                                <tr>
                                  <th className="py-1 text-left">Voucher #</th>
                                  <th className="py-1 text-left">Date</th>
                                  <th className="py-1 text-left font-sans">Party</th>
                                  <th className="py-1 text-left">GSTIN</th>
                                  <th className="py-1 text-right">Taxable ₹</th>
                                  <th className="py-1 text-right">GST ₹</th>
                                  <th className="py-1 text-center font-sans">Alter</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-200/70">
                                {b.vouchers.slice(0, 100).map((v) => (
                                  <tr key={v.id}>
                                    <td className="py-1 font-bold text-slate-900">{v.voucher_number}</td>
                                    <td className="py-1 text-slate-600">{(v.posting_date || "").slice(0, 10)}</td>
                                    <td className="py-1 font-sans text-slate-800 truncate max-w-[200px]">{v.party_name || "Cash / Counter"}</td>
                                    <td className="py-1 text-slate-600">{v.party_gstin || "URP"}</td>
                                    <td className="py-1 text-right">₹{fmt(Number(v.taxable_amount || 0))}</td>
                                    <td className="py-1 text-right">₹{fmt(Number(v.gst_amount || 0))}</td>
                                    <td className="py-1 text-center font-sans">
                                      {onOpenInStudio ? (
                                        <button type="button" onClick={() => onOpenInStudio(v.id)} className="text-[#4c3cce] font-bold hover:underline">Alter</button>
                                      ) : "—"}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
                <tr className="bg-slate-50/70">
                  <td colSpan={6} className="p-0">
                    <button
                      type="button"
                      onClick={() => setExpandedTable(expandedTable === "12" ? null : "12")}
                      className="w-full grid grid-cols-[1fr_70px_110px_100px_100px_100px] items-center px-3 py-2 text-left transition hover:bg-indigo-50/50"
                    >
                      <span className="font-bold text-slate-900 flex items-center gap-1.5">
                        {expandedTable === "12" ? <ChevronDown className="h-3.5 w-3.5 text-[#4c3cce]" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-400" />}
                        <Layers className="h-3.5 w-3.5 text-[#4c3cce]" /> 12 — HSN-Wise Summary of Outward Supplies
                      </span>
                      <span className="text-right font-mono font-bold">{hsnSummary.length}</span>
                      <span className="text-right font-mono">₹{fmt(hsnSummary.reduce((s, h) => s + h.taxable, 0))}</span>
                      <span className="text-right font-mono">₹{fmt(hsnSummary.reduce((s, h) => s + h.igst, 0))}</span>
                      <span className="text-right font-mono">₹{fmt(hsnSummary.reduce((s, h) => s + h.cgst, 0))}</span>
                      <span className="text-right font-mono">₹{fmt(hsnSummary.reduce((s, h) => s + h.sgst, 0))}</span>
                    </button>
                    {expandedTable === "12" && (
                      <div className="bg-slate-50 border-t border-slate-200 px-4 py-2 overflow-x-auto">
                        <table className="w-full text-[10.5px] font-mono">
                          <thead className="text-[9px] uppercase text-slate-500 border-b border-slate-200">
                            <tr><th className="py-1 text-left">HSN/SAC</th><th className="py-1 text-left font-sans">Type</th><th className="py-1 text-right">Count</th><th className="py-1 text-right">Taxable ₹</th><th className="py-1 text-right">IGST ₹</th><th className="py-1 text-right">CGST ₹</th><th className="py-1 text-right">SGST ₹</th></tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200/70">
                            {hsnSummary.length === 0 ? (
                              <tr><td colSpan={7} className="py-3 text-center font-sans text-slate-400">No HSN lines in period.</td></tr>
                            ) : hsnSummary.map((h) => (
                              <tr key={h.hsn}><td className="py-1 font-bold text-[#4c3cce]">{h.hsn}</td><td className="py-1 font-sans">{h.supplyClass}</td><td className="py-1 text-right">{h.count}</td><td className="py-1 text-right">₹{fmt(h.taxable)}</td><td className="py-1 text-right">₹{fmt(h.igst)}</td><td className="py-1 text-right">₹{fmt(h.cgst)}</td><td className="py-1 text-right">₹{fmt(h.sgst)}</td></tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </td>
                </tr>
                <tr className="bg-slate-50/70">
                  <td colSpan={6} className="p-0">
                    <button
                      type="button"
                      onClick={() => setExpandedTable(expandedTable === "13" ? null : "13")}
                      className="w-full grid grid-cols-[1fr_70px_410px] items-center px-3 py-2 text-left transition hover:bg-indigo-50/50"
                    >
                      <span className="font-bold text-slate-900 flex items-center gap-1.5">
                        {expandedTable === "13" ? <ChevronDown className="h-3.5 w-3.5 text-[#4c3cce]" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-400" />}
                        <Layers className="h-3.5 w-3.5 text-[#4c3cce]" /> 13 — Documents Issued (Cancelled / Serial Gap Audit)
                      </span>
                      <span className="text-right font-mono font-bold">{allPeriodVouchers.filter(isOutwardType).length}</span>
                      <span className="text-right font-semibold text-slate-600">
                        {preFilingAudit.serialGaps > 0
                          ? `⚠ ${preFilingAudit.serialGaps} serial gap(s) flagged in top report`
                          : "✓ Continuous serial sequence"}
                      </span>
                    </button>
                    {expandedTable === "13" && (() => {
                      const outDocs = allPeriodVouchers.filter(isOutwardType);
                      const salesSeries = outDocs.filter((v) => v.voucher_type === "SALES").map((v) => v.voucher_number).sort();
                      const cancelled = outDocs.filter((v) => v.status === "CANCELLED").length;
                      const cnCount = outDocs.filter((v) => v.voucher_type === "CREDIT_NOTE").length;
                      const dnCount = outDocs.filter((v) => v.voucher_type === "DEBIT_NOTE").length;
                      return (
                        <div className="bg-slate-50 border-t border-slate-200 px-4 py-2 font-mono text-[10.5px] space-y-1">
                          <div>Sales Series: <strong>{salesSeries[0] || "—"}</strong> → <strong>{salesSeries[salesSeries.length - 1] || "—"}</strong> | Total: {salesSeries.length} | Cancelled: {cancelled} | Net Issued: {salesSeries.length - outDocs.filter((v) => v.voucher_type === "SALES" && v.status === "CANCELLED").length}</div>
                          <div>Credit Notes: {cnCount} | Outward Debit Notes: {dnCount} | Missing Serial Gaps: {preFilingAudit.serialGaps}</div>
                        </div>
                      );
                    })()}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== STEP 4: SAVE & FILE ACTION BAR ==================== */}
      <div className="bg-indigo-50/70 border border-indigo-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-bold text-slate-900">Ready to Submit {mode} ({retPeriod}):</span>
          <input
            value={evcOtp}
            onChange={(e) => setEvcOtp(e.target.value)}
            placeholder="EVC OTP (for Step 4 File)"
            className="w-40 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-[11px]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleSave}
            className="rounded-lg border border-emerald-400 bg-white hover:bg-emerald-50 disabled:opacity-50 px-3 py-1.5 font-bold text-emerald-800"
          >
            3. Save {mode} to Portal API
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleFile}
            className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] disabled:opacity-50 px-3.5 py-1.5 font-bold text-white"
          >
            4. File {mode} via EVC OTP
          </button>
        </div>
      </div>
    </div>
  );
}
