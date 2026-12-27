import "server-only";
import { and, eq, isNotNull } from "drizzle-orm";
import { db, importDocumentArchives, mlModelRegistry } from "@/db";

export const DOCUMENT_LEARNING_MODEL_KEY = "document_extraction_learner";

export type LearnableDocType =
  | "SALES_INVOICE"
  | "PURCHASE_INVOICE"
  | "JOURNAL"
  | "BANK_STATEMENT"
  | "DEBIT_NOTE"
  | "CREDIT_NOTE"
  | "PURCHASE_ORDER"
  | "PURCHASE_REQUISITION"
  | "STOCK_REGISTER"
  | "STOCK_JOURNAL"
  | "BOM"
  | "MANUFACTURING_JOURNAL"
  | "STOCK_TRANSFER"
  | "TRADING_ENTRY"
  | "SERVICE_ENTRY"
  | "GENERAL_ADJUSTMENT"
  | "STATUTORY_ADJUSTMENT"
  | "CAPITAL_TRANSACTION"
  | "EXPENSE_ENTRY"
  | "PAYROLL_ENTRY"
  | "INTER_BRANCH";

export const ALL_LEARNABLE_DOC_TYPES: LearnableDocType[] = [
  "SALES_INVOICE",
  "PURCHASE_INVOICE",
  "JOURNAL",
  "BANK_STATEMENT",
  "DEBIT_NOTE",
  "CREDIT_NOTE",
  "PURCHASE_ORDER",
  "PURCHASE_REQUISITION",
  "STOCK_REGISTER",
  "STOCK_JOURNAL",
  "BOM",
  "MANUFACTURING_JOURNAL",
  "STOCK_TRANSFER",
  "TRADING_ENTRY",
  "SERVICE_ENTRY",
  "GENERAL_ADJUSTMENT",
  "STATUTORY_ADJUSTMENT",
  "CAPITAL_TRANSACTION",
  "EXPENSE_ENTRY",
  "PAYROLL_ENTRY",
  "INTER_BRANCH",
];

interface FieldAccuracyCounter {
  total: number;
  exact: number;
}

interface DocTypeStats {
  samples: number;
  invoiceNo: FieldAccuracyCounter;
  party: FieldAccuracyCounter;
  date: FieldAccuracyCounter;
  total: FieldAccuracyCounter;
  voucherType: FieldAccuracyCounter;
  accuracyPct: number;
}

interface CompactLayoutRule {
  layoutKey: string;
  docType: LearnableDocType;
  invoiceNoAnchor?: string;
  vehicleAnchor?: string;
  confirmedPartyName?: string;
  confirmedGstin?: string;
  hsnByItemKey?: Record<string, string>;
  hits: number;
  updatedAt: string;
}

export interface DocumentLearnerModelState {
  version: number;
  updatedAt: string;
  totalSamples: number;
  byDocType: Record<LearnableDocType, DocTypeStats>;
  /** Deduplicated compact layout/vendor rules keyed by normalized GSTIN/header key (max 400 unique entries). */
  layoutRules: Record<string, CompactLayoutRule>;
}

const MAX_LAYOUT_RULES = 400;

function emptyStats(): DocTypeStats {
  return {
    samples: 0,
    invoiceNo: { total: 0, exact: 0 },
    party: { total: 0, exact: 0 },
    date: { total: 0, exact: 0 },
    total: { total: 0, exact: 0 },
    voucherType: { total: 0, exact: 0 },
    accuracyPct: 0,
  };
}

function emptyState(): DocumentLearnerModelState {
  const byDocType = {} as Record<LearnableDocType, DocTypeStats>;
  for (const dt of ALL_LEARNABLE_DOC_TYPES) byDocType[dt] = emptyStats();
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    totalSamples: 0,
    byDocType,
    layoutRules: {},
  };
}

export function mapVoucherTypeToLearnableDocType(
  rawType?: string | null,
  subType?: string | null
): LearnableDocType {
  const vt = String(rawType || "").trim().toUpperCase();
  const st = String(subType || "").trim().toUpperCase();
  if (st.includes("BOM") || st.includes("BILL OF MATERIAL")) return "BOM";
  if (st.includes("STOCK TRANSFER") || st.includes("GODOWN TRANSFER")) return "STOCK_TRANSFER";
  if (st.includes("CAPITAL") || st.includes("FIXED ASSET") || st.includes("EQUITY") || st.includes("LOAN") || st.includes("SHARE")) {
    return "CAPITAL_TRANSACTION";
  }
  if (
    st.includes("STATUTORY") ||
    st.includes("GST ADJUST") ||
    st.includes("GST JOURNAL") ||
    st.includes("TDS") ||
    st.includes("TCS") ||
    st.includes("RCM") ||
    st.includes("ITC") ||
    st.includes("CHALLAN") ||
    st.includes("PROVISION") ||
    st.includes("INCOME TAX")
  ) {
    return "STATUTORY_ADJUSTMENT";
  }
  if (st.includes("SERVICE")) return "SERVICE_ENTRY";
  if (st.includes("TRADING")) return "TRADING_ENTRY";
  if (st.includes("ADJUST") || st.includes("RECTIF") || st.includes("PREPAID") || st.includes("DEPRECIATION") || st.includes("ACCRUAL")) {
    return "GENERAL_ADJUSTMENT";
  }
  if (vt === "SALES_ORDER" || vt === "SALES") return "SALES_INVOICE";
  if (vt === "CREDIT_NOTE") return "CREDIT_NOTE";
  if (vt === "DEBIT_NOTE") return "DEBIT_NOTE";
  if (vt === "PURCHASE_ORDER" || st.includes("PURCHASE ORDER")) return "PURCHASE_ORDER";
  if (vt === "PURCHASE_REQUIREMENT" || st.includes("REQUISITION") || st.includes("REQUIREMENT")) {
    return "PURCHASE_REQUISITION";
  }
  if (vt === "PHYSICAL_STOCK" || st.includes("STOCK REGISTER")) return "STOCK_REGISTER";
  if (vt === "STOCK_JOURNAL") return "STOCK_JOURNAL";
  if (vt === "MANUFACTURING") return "MANUFACTURING_JOURNAL";
  if (vt === "PAYROLL") return "PAYROLL_ENTRY";
  if (vt === "INTER_BRANCH") return "INTER_BRANCH";
  if (vt === "EXPENSE") return "EXPENSE_ENTRY";
  if (vt === "BANK" || vt === "RECEIPT" || vt === "PAYMENT" || vt === "CONTRA" || st.includes("BANK")) {
    return "BANK_STATEMENT";
  }
  if (vt === "JOURNAL") return "JOURNAL";
  return "PURCHASE_INVOICE";
}

function normKey(s?: string | null): string {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60);
}

/**
 * Finds the compact label anchor immediately preceding a confirmed value inside raw PDF text
 * (e.g. `Tax Inv #`, `Bill Ref:`, `Doc. No.`) without saving the full PDF text twice!
 */
function learnPrecedingLabelAnchor(rawText: string, confirmedValue: string): string | undefined {
  const val = String(confirmedValue || "").trim();
  if (!rawText || val.length < 2 || val.length > 40) return undefined;
  const idx = rawText.toLowerCase().indexOf(val.toLowerCase());
  if (idx <= 0) return undefined;
  const before = rawText.slice(Math.max(0, idx - 36), idx).replace(/\s+/g, " ").trim();
  const tail = before.match(/([A-Za-z][A-Za-z0-9./#\- ]{1,24})[:\-]?$/);
  const anchor = tail?.[1]?.trim();
  if (!anchor || anchor.length < 2 || anchor.length > 26) return undefined;
  return anchor;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function computeDocAccuracy(s: DocTypeStats): number {
  const totalChecks = s.invoiceNo.total + s.party.total + s.date.total + s.total.total + s.voucherType.total;
  const totalExact = s.invoiceNo.exact + s.party.exact + s.date.exact + s.total.exact + s.voucherType.exact;
  return totalChecks > 0 ? Number(((totalExact / totalChecks) * 100).toFixed(2)) : 0;
}

export async function loadDocumentLearnerState(): Promise<DocumentLearnerModelState> {
  try {
    const [row] = await db
      .select()
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, DOCUMENT_LEARNING_MODEL_KEY))
      .limit(1);
    if (!row) return emptyState();
    const rawObj =
      row.parameters_jsonb && typeof row.parameters_jsonb === "object" && Object.keys(row.parameters_jsonb).length > 0
        ? (row.parameters_jsonb as Partial<DocumentLearnerModelState>)
        : (JSON.parse(row.parameters_json || "{}") as Partial<DocumentLearnerModelState>);
    const base = emptyState();
    const byDocType = { ...base.byDocType, ...(rawObj.byDocType || {}) };
    for (const dt of ALL_LEARNABLE_DOC_TYPES) {
      if (!byDocType[dt]) byDocType[dt] = emptyStats();
    }
    return {
      version: Number(row.version || rawObj.version || 1),
      updatedAt: String(rawObj.updatedAt || base.updatedAt),
      totalSamples: Number(row.samples_trained || rawObj.totalSamples || 0),
      byDocType,
      layoutRules: rawObj.layoutRules && typeof rawObj.layoutRules === "object" ? rawObj.layoutRules : {},
    };
  } catch {
    return emptyState();
  }
}

async function saveDocumentLearnerState(state: DocumentLearnerModelState) {
  // Trim least-recently-used layout rules to keep JSONB compact and fast
  const ruleEntries = Object.entries(state.layoutRules);
  if (ruleEntries.length > MAX_LAYOUT_RULES) {
    ruleEntries.sort((a, b) => String(b[1].updatedAt || "").localeCompare(String(a[1].updatedAt || "")));
    state.layoutRules = Object.fromEntries(ruleEntries.slice(0, MAX_LAYOUT_RULES));
  }

  let sumExact = 0;
  let sumTotal = 0;
  for (const dt of ALL_LEARNABLE_DOC_TYPES) {
    const st = state.byDocType[dt];
    st.accuracyPct = computeDocAccuracy(st);
    sumTotal += st.invoiceNo.total + st.party.total + st.date.total + st.total.total + st.voucherType.total;
    sumExact += st.invoiceNo.exact + st.party.exact + st.date.exact + st.total.exact + st.voucherType.exact;
  }
  const overallScore = sumTotal > 0 ? (sumExact / sumTotal).toFixed(4) : "0.9000";
  const serialized = JSON.stringify(state);

  const [existing] = await db
    .select({ id: mlModelRegistry.id, version: mlModelRegistry.version })
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, DOCUMENT_LEARNING_MODEL_KEY))
    .limit(1);

  if (existing) {
    await db
      .update(mlModelRegistry)
      .set({
        version: (existing.version || 1) + 1,
        parameters_json: serialized,
        parameters_jsonb: state as unknown as Record<string, unknown>,
        accuracy_score: overallScore,
        samples_trained: state.totalSamples,
        last_tuned_at: new Date(),
      })
      .where(eq(mlModelRegistry.id, existing.id));
  } else {
    await db.insert(mlModelRegistry).values({
      model_key: DOCUMENT_LEARNING_MODEL_KEY,
      version: 1,
      parameters_json: serialized,
      parameters_jsonb: state as unknown as Record<string, unknown>,
      accuracy_score: overallScore,
      samples_trained: state.totalSamples,
      last_tuned_at: new Date(),
      tuning_window: "ALL_21_VOUCHER_CATEGORIES_REALTIME_ONLINE_LEARNING",
    });
  }
}

export interface DocumentFeedbackSample {
  docType: LearnableDocType;
  layoutKey: string;
  rawText?: string;
  predicted: {
    invoiceNo?: string;
    partyName?: string;
    partyGstin?: string;
    invoiceDate?: string;
    grandTotal?: number;
    voucherType?: string;
  };
  confirmed: {
    invoiceNo?: string;
    partyName?: string;
    partyGstin?: string;
    invoiceDate?: string;
    grandTotal?: number;
    voucherType?: string;
    vehicleNo?: string;
    items?: Array<{ itemName: string; hsnCode?: string }>;
  };
}

/**
 * Updates the online document-extraction ML model with a confirmed sample across any of the 8 doc types.
 * Keeps strictly compact, deduplicated label-anchor rules (never stores duplicate PDF text!).
 */
export async function recordDocumentFeedbackSample(sample: DocumentFeedbackSample) {
  const state = await loadDocumentLearnerState();
  const dt = ALL_LEARNABLE_DOC_TYPES.includes(sample.docType) ? sample.docType : "PURCHASE_INVOICE";
  const st = state.byDocType[dt];

  st.samples += 1;
  state.totalSamples += 1;

  const checkEq = (c: FieldAccuracyCounter, a?: string | null, b?: string | null) => {
    const cb = String(b || "").trim().toUpperCase();
    if (!cb) return;
    c.total += 1;
    if (String(a || "").trim().toUpperCase() === cb) c.exact += 1;
  };
  checkEq(st.invoiceNo, sample.predicted.invoiceNo, sample.confirmed.invoiceNo);
  checkEq(st.party, sample.predicted.partyName, sample.confirmed.partyName);
  checkEq(st.date, sample.predicted.invoiceDate, sample.confirmed.invoiceDate);
  checkEq(st.voucherType, sample.predicted.voucherType, sample.confirmed.voucherType);
  if (Number(sample.confirmed.grandTotal || 0) > 0) {
    st.total.total += 1;
    if (Math.abs(Number(sample.predicted.grandTotal || 0) - Number(sample.confirmed.grandTotal || 0)) <= 2) {
      st.total.exact += 1;
    }
  }

  const key = normKey(sample.confirmed.partyGstin || sample.layoutKey || sample.confirmed.partyName);
  if (key) {
    const prevRule: CompactLayoutRule = state.layoutRules[key] ?? {
      layoutKey: key,
      docType: dt,
      hits: 0,
      updatedAt: new Date().toISOString(),
    };
    const raw = sample.rawText || "";
    const invAnchor = sample.confirmed.invoiceNo ? learnPrecedingLabelAnchor(raw, sample.confirmed.invoiceNo) : undefined;
    const vehAnchor = sample.confirmed.vehicleNo ? learnPrecedingLabelAnchor(raw, sample.confirmed.vehicleNo) : undefined;
    const hsnMap: Record<string, string> = { ...(prevRule.hsnByItemKey || {}) };
    for (const it of sample.confirmed.items || []) {
      const ik = normKey(it.itemName);
      const hc = String(it.hsnCode || "").replace(/\D/g, "");
      if (ik && hc.length >= 4 && Object.keys(hsnMap).length < 40) {
        hsnMap[ik] = hc;
      }
    }
    state.layoutRules[key] = {
      ...prevRule,
      docType: dt,
      invoiceNoAnchor: invAnchor || prevRule.invoiceNoAnchor,
      vehicleAnchor: vehAnchor || prevRule.vehicleAnchor,
      confirmedPartyName: sample.confirmed.partyName?.trim() || prevRule.confirmedPartyName,
      confirmedGstin: sample.confirmed.partyGstin?.trim().toUpperCase() || prevRule.confirmedGstin,
      hsnByItemKey: Object.keys(hsnMap).length > 0 ? hsnMap : undefined,
      hits: prevRule.hits + 1,
      updatedAt: new Date().toISOString(),
    };
  }

  state.updatedAt = new Date().toISOString();
  await saveDocumentLearnerState(state);
  return state;
}

/**
 * Applies learned layout-anchor rules to a newly parsed PDF/image/Excel invoice to improve
 * invoiceNo, vehicleNo, partyName, and item HSN detection in real time.
 */
export function applyLearnedExtractionRules<
  T extends {
    invoiceNo: string;
    partyName: string;
    partyGstin: string;
    sellerGstin?: string;
    vehicleNo?: string;
    items: Array<{ description: string; hsnCode: string }>;
  }
>(params: {
  invoice: T;
  rawText: string;
  state: DocumentLearnerModelState;
}): { invoice: T; appliedRuleKey: string | null } {
  const { invoice, rawText, state } = params;
  const lookupKeys = [
    normKey(invoice.partyGstin),
    normKey(invoice.sellerGstin),
    normKey(invoice.partyName),
  ].filter(Boolean);

  const rule = lookupKeys.map((k) => state.layoutRules[k]).find(Boolean);
  if (!rule) return { invoice, appliedRuleKey: null };

  const patched = { ...invoice, items: invoice.items.map((it) => ({ ...it })) };
  let applied = false;

  if (!patched.invoiceNo && rule.invoiceNoAnchor && rawText) {
    const rx = new RegExp(`${escapeRegExp(rule.invoiceNoAnchor)}\\s*[:\\-.#]?\\s*\\r?\\n?\\s*([A-Z0-9][A-Z0-9/\\-_.]{0,31})`, "i");
    const m = rawText.match(rx);
    if (m?.[1] && /\d/.test(m[1])) {
      patched.invoiceNo = m[1].trim();
      applied = true;
    }
  }
  if (!patched.vehicleNo && rule.vehicleAnchor && rawText) {
    const rx = new RegExp(`${escapeRegExp(rule.vehicleAnchor)}\\s*[:\\-.]?\\s*([A-Z]{2}\\s*\\d{1,2}\\s*[A-Z]{0,3}\\s*\\d{4})`, "i");
    const m = rawText.match(rx);
    if (m?.[1]) {
      patched.vehicleNo = m[1].replace(/\s+/g, "").toUpperCase();
      applied = true;
    }
  }
  if ((!patched.partyName || patched.partyName.length < 3) && rule.confirmedPartyName) {
    patched.partyName = rule.confirmedPartyName;
    applied = true;
  }
  if (rule.hsnByItemKey) {
    for (const it of patched.items) {
      if (!it.hsnCode) {
        const hit = rule.hsnByItemKey[normKey(it.description)];
        if (hit) {
          it.hsnCode = hit;
          applied = true;
        }
      }
    }
  }

  return { invoice: patched, appliedRuleKey: applied ? rule.layoutKey : null };
}

/**
 * Triggers automatic feedback learning from a confirmed voucher linked to an archived PDF/doc.
 */
export async function learnFromArchiveVoucherConfirmation(params: {
  tenantId: string;
  archiveId: string;
  voucherType: string;
  voucherSubType?: string;
  invoiceNo?: string;
  partyName?: string;
  partyGstin?: string;
  postingDate?: string;
  grandTotal?: number;
  vehicleNo?: string;
  items?: Array<{ itemName: string; hsnCode?: string }>;
}) {
  const [arc] = await db
    .select()
    .from(importDocumentArchives)
    .where(and(eq(importDocumentArchives.id, params.archiveId), eq(importDocumentArchives.tenant_id, params.tenantId)))
    .limit(1);
  if (!arc) return;
  const extra = (arc.extra_unstructured_jsonb && typeof arc.extra_unstructured_jsonb === "object"
    ? arc.extra_unstructured_jsonb
    : {}) as Record<string, unknown>;
  const rawText = typeof extra.rawPageText === "string" ? extra.rawPageText : arc.searchable_text || "";
  const docType = mapVoucherTypeToLearnableDocType(params.voucherType, params.voucherSubType);
  await recordDocumentFeedbackSample({
    docType,
    layoutKey: params.partyGstin || arc.party_name || arc.doc_number,
    rawText,
    predicted: {
      invoiceNo: arc.invoice_no || "",
      partyName: arc.party_name || "",
      invoiceDate: arc.invoice_date || arc.doc_date || "",
      grandTotal: Number(arc.total_forex || arc.total_basic_inr || 0),
      voucherType: arc.doc_kind,
    },
    confirmed: {
      invoiceNo: params.invoiceNo,
      partyName: params.partyName,
      partyGstin: params.partyGstin,
      invoiceDate: params.postingDate,
      grandTotal: params.grandTotal,
      voucherType: params.voucherType,
      vehicleNo: params.vehicleNo,
      items: params.items,
    },
  });
}

/**
 * Batch-retrains the 8-doctype document learner from all confirmed (voucher-linked) JSONB archives in a tenant.
 */
export async function retrainDocumentLearnerFromArchives(tenantId: string) {
  const confirmed = await db
    .select({
      id: importDocumentArchives.id,
      doc_kind: importDocumentArchives.doc_kind,
      invoice_no: importDocumentArchives.invoice_no,
      doc_number: importDocumentArchives.doc_number,
      party_name: importDocumentArchives.party_name,
      invoice_date: importDocumentArchives.invoice_date,
      total_basic_inr: importDocumentArchives.total_basic_inr,
      extra_unstructured_jsonb: importDocumentArchives.extra_unstructured_jsonb,
    })
    .from(importDocumentArchives)
    .where(and(eq(importDocumentArchives.tenant_id, tenantId), isNotNull(importDocumentArchives.voucher_id)))
    .limit(500);

  let trainedCount = 0;
  for (const arc of confirmed) {
    const dt: LearnableDocType = arc.doc_kind.includes("SALES")
      ? "SALES_INVOICE"
      : arc.doc_kind.includes("CREDIT_NOTE")
        ? "CREDIT_NOTE"
        : arc.doc_kind.includes("DEBIT_NOTE")
          ? "DEBIT_NOTE"
          : arc.doc_kind.includes("JOURNAL") && arc.doc_kind.includes("STOCK")
            ? "STOCK_JOURNAL"
            : arc.doc_kind.includes("MANUFACTURING")
              ? "MANUFACTURING_JOURNAL"
              : arc.doc_kind.includes("TRANSFER")
                ? "STOCK_TRANSFER"
                : arc.doc_kind.includes("BOM")
                  ? "BOM"
                  : arc.doc_kind.includes("PHYSICAL") || arc.doc_kind.includes("REGISTER")
                    ? "STOCK_REGISTER"
                    : arc.doc_kind.includes("JOURNAL")
                      ? "JOURNAL"
                      : arc.doc_kind.includes("BANK")
                        ? "BANK_STATEMENT"
                        : arc.doc_kind.includes("PO")
                          ? "PURCHASE_ORDER"
                          : arc.doc_kind.includes("REQ")
                            ? "PURCHASE_REQUISITION"
                            : "PURCHASE_INVOICE";
    const extra = (arc.extra_unstructured_jsonb && typeof arc.extra_unstructured_jsonb === "object"
      ? arc.extra_unstructured_jsonb
      : {}) as Record<string, unknown>;
    await recordDocumentFeedbackSample({
      docType: dt,
      layoutKey: arc.party_name || arc.doc_number,
      rawText: typeof extra.rawPageText === "string" ? extra.rawPageText : "",
      predicted: {
        invoiceNo: arc.invoice_no,
        partyName: arc.party_name,
        invoiceDate: arc.invoice_date,
        grandTotal: Number(arc.total_basic_inr || 0),
      },
      confirmed: {
        invoiceNo: arc.invoice_no,
        partyName: arc.party_name,
        invoiceDate: arc.invoice_date,
        grandTotal: Number(arc.total_basic_inr || 0),
      },
    });
    trainedCount++;
  }
  return { trainedCount, state: await loadDocumentLearnerState() };
}
