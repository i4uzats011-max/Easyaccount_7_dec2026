import { verifyGstinChecksum } from "@/lib/gstin-utils";

export type AuditSeverity = "ERROR" | "WARN" | "INFO";

export interface DocumentAuditIssue {
  code: string;
  severity: AuditSeverity;
  field: string;
  message: string;
  suggestion?: string;
}

export interface DocumentAuditReport {
  ok: boolean;
  errorCount: number;
  warnCount: number;
  infoCount: number;
  issues: DocumentAuditIssue[];
}

export function auditBankEntryRow(params: {
  date: string;
  partyName: string;
  amount: number;
  type: "PAYMENT" | "RECEIPT";
  narration: string;
  refNo?: string;
  periodFrom?: string;
  periodTo?: string;
  targetAccountId?: string | null;
  confidence?: number;
  source?: string;
  topCandidate?: { accountId: string; accountName: string; confidence: number } | null;
  possibleDuplicate?: { voucherNumber: string; postingDate: string; amount: number } | null;
  balanceVerified?: boolean;
}): DocumentAuditReport {
  const issues: DocumentAuditIssue[] = [];
  const narr = `${params.narration || ""} ${params.refNo || ""}`.trim();
  const amt = Number(params.amount || 0);

  // 1. Date validation
  if (!/^\d{4}-\d{2}-\d{2}$/.test(params.date || "")) {
    issues.push({
      code: "INVALID_DATE",
      severity: "ERROR",
      field: "date",
      message: "Valid YYYY-MM-DD date required.",
    });
  } else {
    const tomorrowIso = new Date(Date.now() + 330 * 60_000 + 86400000).toISOString().slice(0, 10);
    if (params.date > tomorrowIso) {
      issues.push({
        code: "FUTURE_DATE",
        severity: "WARN",
        field: "date",
        message: `Date ${params.date} is in the future — verify statement date.`,
      });
    }
    if (params.periodFrom && params.date < params.periodFrom) {
      issues.push({
        code: "DATE_BEFORE_PERIOD",
        severity: "WARN",
        field: "date",
        message: `Date ${params.date} is before statement period (${params.periodFrom}).`,
      });
    }
    if (params.periodTo && params.date > params.periodTo) {
      issues.push({
        code: "DATE_AFTER_PERIOD",
        severity: "WARN",
        field: "date",
        message: `Date ${params.date} is after statement period (${params.periodTo}).`,
      });
    }
  }

  // 2. Party / Ledger validation
  if (!params.partyName || !params.partyName.trim()) {
    issues.push({
      code: "MISSING_LEDGER",
      severity: "ERROR",
      field: "partyName",
      message: "Party / Ledger name is required.",
    });
  } else if (!params.targetAccountId && (params.confidence ?? 0) < 60) {
    issues.push({
      code: "NEW_OR_UNMATCHED_LEDGER",
      severity: "INFO",
      field: "partyName",
      message: "New ledger will be created unless you pick an existing GL.",
    });
  }

  // 3. Amount validation
  if (!Number.isFinite(amt) || amt <= 0) {
    issues.push({
      code: "INVALID_AMOUNT",
      severity: "ERROR",
      field: "amount",
      message: "Amount must be greater than ₹0.00.",
    });
  }

  // 4. Payment vs Receipt direction conflict check
  if (params.type === "PAYMENT" && /\b(?:NEFT[-\s]CR|IMPS[-\s]CR|UPI[-\s]CR|RTGS[-\s]CR|CREDIT(?!\s+(?:CARD|LIMIT|FACILITY|NOTE|LINE))|BY\s+CLG|INTEREST\s+PD|DEPOSIT)\b/i.test(narr)) {
    issues.push({
      code: "TYPE_DIRECTION_CONFLICT",
      severity: "WARN",
      field: "type",
      message: "Narration suggests a Credit/Receipt, but Type is set to Payment.",
      suggestion: "Verify Dr/Cr column or switch to Receipt.",
    });
  }
  if (params.type === "RECEIPT" && /\b(?:GIB\/.*(?:ICEGATE|GST)|BILL\s*ID:|ATM\s*WDL|CASH\s*WDL|NEFT[-\s]DR|IMPS[-\s]DR|UPI[-\s]DR|RTGS[-\s]DR|CHARGES?|DEBITED)\b/i.test(narr)) {
    issues.push({
      code: "TYPE_DIRECTION_CONFLICT",
      severity: "WARN",
      field: "type",
      message: "Narration suggests a Debit/Payment (statutory/bill/ATM), but Type is Receipt.",
      suggestion: "Verify Dr/Cr column or switch to Payment.",
    });
  }

  // 5. ML model mismatch warning (user picked/got a different ledger than high-confidence ML prediction)
  if (
    params.topCandidate &&
    params.topCandidate.confidence >= 85 &&
    params.targetAccountId &&
    params.topCandidate.accountId !== params.targetAccountId
  ) {
    issues.push({
      code: "ML_LEDGER_MISMATCH",
      severity: "WARN",
      field: "partyName",
      message: `ML strongly predicts "${params.topCandidate.accountName}" (${params.topCandidate.confidence}%).`,
    });
  }

  // 6. Duplicate voucher guard
  if (params.possibleDuplicate) {
    issues.push({
      code: "POSSIBLE_DUPLICATE",
      severity: "WARN",
      field: "narration",
      message: `May duplicate ${params.possibleDuplicate.voucherNumber} (${params.possibleDuplicate.postingDate}, ₹${params.possibleDuplicate.amount.toLocaleString("en-IN")}).`,
    });
  }

  // 7. Statutory Income Tax / TDS hints
  if (params.type === "PAYMENT" && amt > 10000 && /\b(cash\s*wdl|atm\s*cash|cash\s*payment|to\s*cash)\b/i.test(narr)) {
    issues.push({
      code: "SEC_40A_3_CASH",
      severity: "WARN",
      field: "amount",
      message: "Cash > ₹10,000 — ensure not a single-day cash expense (Sec 40A(3)).",
    });
  }
  if (params.type === "RECEIPT" && amt >= 200000 && /\b(cash\s*dep|by\s*cash|cdm)\b/i.test(narr)) {
    issues.push({
      code: "SEC_269ST_CASH",
      severity: "ERROR",
      field: "amount",
      message: "Cash deposit ≥ ₹2,00,000 — verify Sec 269ST compliance before posting.",
    });
  }
  if (params.type === "PAYMENT" && amt >= 20000) {
    if (amt > 50000 && /\b(audit|legal|advocate|consult|professional|ca\s*fee)\b/i.test(narr)) {
      issues.push({ code: "TDS_194J", severity: "INFO", field: "amount", message: "Verify TDS u/s 194J / ITA 2025 Sec 393(1) (2% tech / 10% prof) above ₹50,000 p.a." });
    } else if (amt > 30000 && /\b(freight|transport|logistics|cha\b|clearing|cfs|shipping|courier)\b/i.test(narr)) {
      issues.push({ code: "TDS_194C", severity: "INFO", field: "amount", message: "Verify TDS u/s 194C / ITA 2025 Sec 393(1) (1% Ind / 2% Co) on contractor/freight payment (>₹30k single / >₹1L FY agg.)." });
    } else if (amt > 50000 && /\b(rent|lease)\b/i.test(narr)) {
      issues.push({ code: "TDS_194I", severity: "INFO", field: "amount", message: "Verify TDS u/s 194I / ITA 2025 Sec 393(1) (2% P&M / 10% Building) on rent >₹50,000/month." });
    } else if (amt > 20000 && /\b(commission|brokerage)\b/i.test(narr)) {
      issues.push({ code: "TDS_194H", severity: "INFO", field: "amount", message: "Verify TDS u/s 194H / ITA 2025 Sec 393(1) (2%) on commission/brokerage >₹20,000 p.a." });
    }
  }

  const errorCount = issues.filter((i) => i.severity === "ERROR").length;
  const warnCount = issues.filter((i) => i.severity === "WARN").length;
  const infoCount = issues.filter((i) => i.severity === "INFO").length;
  return { ok: errorCount === 0, errorCount, warnCount, infoCount, issues };
}

export function auditParsedBillDocument(params: {
  partyName?: string;
  partyGstin?: string;
  supplierInvoiceNo?: string;
  invoiceDate?: string;
  taxableAmount?: number;
  gstAmount?: number;
  grandTotal?: number;
  billKind?: "SERVICE_BILL" | "GOODS_BILL";
  items?: Array<{ description?: string; hsnCode?: string; qty?: number; rate?: number; gstRate?: number }>;
}): DocumentAuditReport {
  const issues: DocumentAuditIssue[] = [];
  const gstin = (params.partyGstin || "").trim().toUpperCase();
  const invNo = (params.supplierInvoiceNo || "").trim();
  const taxable = Number(params.taxableAmount || 0);
  const gst = Number(params.gstAmount || 0);
  const grand = Number(params.grandTotal || 0);
  const items = params.items ?? [];

  if (!params.partyName?.trim()) {
    issues.push({ code: "MISSING_PARTY", severity: "ERROR", field: "partyName", message: "Supplier / Party name not detected — enter manually." });
  }
  if (!invNo) {
    issues.push({ code: "MISSING_INV_NO", severity: "WARN", field: "supplierInvoiceNo", message: "Invoice / Bill number not detected — verify before saving." });
  }
  if (gstin && !verifyGstinChecksum(gstin)) {
    issues.push({ code: "INVALID_GSTIN", severity: "ERROR", field: "partyGstin", message: `GSTIN "${gstin}" failed 15-char format/checksum validation.` });
  }
  if (!params.invoiceDate || !/^\d{4}-\d{2}-\d{2}$/.test(params.invoiceDate)) {
    issues.push({ code: "MISSING_DATE", severity: "WARN", field: "invoiceDate", message: "Invoice date not clearly detected — confirm date." });
  }
  if (taxable > 0 && grand > 0 && Math.abs(taxable + gst - grand) > 2.0) {
    issues.push({
      code: "TOTAL_MISMATCH",
      severity: "WARN",
      field: "grandTotal",
      message: `Taxable (₹${taxable.toFixed(2)}) + GST (₹${gst.toFixed(2)}) ≠ Total (₹${grand.toFixed(2)}). Check round-off / discount / freight.`,
    });
  }
  if (grand <= 0 && items.length === 0) {
    issues.push({ code: "NO_AMOUNTS", severity: "ERROR", field: "items", message: "No line items or total amount detected — verify scanned bill or upload text PDF/CSV." });
  }
  if (params.billKind === "SERVICE_BILL") {
    issues.push({ code: "SERVICE_JV_REQUIRED", severity: "INFO", field: "voucherType", message: "Service Bill (SAC 99 / service keywords) — system auto-switches to Service JV (no stock movement)." });
  } else if (grand > 50000) {
    issues.push({ code: "EWAY_BILL_CHECK", severity: "INFO", field: "grandTotal", message: "Goods bill > ₹50,000 — verify E-Way Bill requirement (Rule 138 CGST)." });
  }
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it.qty || it.qty <= 0 || !it.rate || it.rate <= 0) {
      issues.push({ code: "ITEM_QTY_RATE", severity: "ERROR", field: `items[${i}]`, message: `Line #${i + 1} (${it.description || "Item"}) has invalid qty/rate.` });
    }
    const cleanHsn = (it.hsnCode || "").replace(/\D/g, "");
    if (cleanHsn && cleanHsn.length < 4) {
      issues.push({ code: "SHORT_HSN", severity: "WARN", field: `items[${i}]`, message: `Line #${i + 1} HSN/SAC "${cleanHsn}" is shorter than 4 digits.` });
    }
  }

  const errorCount = issues.filter((i) => i.severity === "ERROR").length;
  const warnCount = issues.filter((i) => i.severity === "WARN").length;
  const infoCount = issues.filter((i) => i.severity === "INFO").length;
  return { ok: errorCount === 0, errorCount, warnCount, infoCount, issues };
}
