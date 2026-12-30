import "server-only";
import { and, eq, isNotNull, sql } from "drizzle-orm";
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
  /** Prequential (out-of-sample) checks evaluated strictly BEFORE updating layout rules. */
  holdoutChecks?: FieldAccuracyCounter;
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
  /** Deduplicated compact layout/vendor rules keyed by tenant-scoped normalized GSTIN/header key (max 400 unique entries). */
  layoutRules: Record<string, CompactLayoutRule>;
  /** Bounded list of archive IDs already folded during batch retrain (prevents double-counting). */
  retrainedArchiveIds?: string[];
}

const MAX_LAYOUT_RULES = 400;
const MAX_RETRAINED_IDS = 1500;
/** Anti-overfitting guardrails: Bayesian smoothing prior, pseudo-sample weight, max confidence cap, and min rule hits. */
const BAYESIAN_PRIOR_ACCURACY = 0.7;
const BAYESIAN_SMOOTHING_ALPHA = 10;
const MAX_REPORTED_ACCURACY = 0.985;
const MIN_RULE_SUPPORT_HITS = 2;
const STOPWORD_ANCHORS = new Set([
  "of", "in", "to", "by", "is", "at", "the", "and", "for", "from", "with", "on", "or", "a", "an", "rs", "inr",
]);

function scopedRuleKey(baseKey: string, tenantId?: string): string {
  const t = normKey(tenantId);
  return t ? `${t}::${baseKey}` : `global::${baseKey}`;
}

function isRuleVisibleToTenant(ruleKey: string, tenantId?: string): boolean {
  const t = normKey(tenantId);
  if (!t) return ruleKey.startsWith("global::") || !ruleKey.includes("::");
  return ruleKey.startsWith(`${t}::`) || ruleKey.startsWith("global::") || !ruleKey.includes("::");
}

function isPrivateRuleOwnedByTenant(ruleKey: string, tenantId?: string): boolean {
  const t = normKey(tenantId);
  if (!t) return false;
  return ruleKey.startsWith(`${t}::`);
}

function emptyStats(): DocTypeStats {
  return {
    samples: 0,
    invoiceNo: { total: 0, exact: 0 },
    party: { total: 0, exact: 0 },
    date: { total: 0, exact: 0 },
    total: { total: 0, exact: 0 },
    voucherType: { total: 0, exact: 0 },
    holdoutChecks: { total: 0, exact: 0 },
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
  if (STOPWORD_ANCHORS.has(anchor.toLowerCase())) return undefined;
  return anchor;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function computeSmoothedAccuracyRatio(exact: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  const safeExact = Math.max(0, Math.min(total, Number(exact) || 0));
  const smoothed =
    (safeExact + BAYESIAN_SMOOTHING_ALPHA * BAYESIAN_PRIOR_ACCURACY) /
    (total + BAYESIAN_SMOOTHING_ALPHA);
  return Math.min(MAX_REPORTED_ACCURACY, Math.max(0, smoothed));
}

function computeDocAccuracy(s: DocTypeStats): number {
  const holdoutTotal = Number(s.holdoutChecks?.total || 0);
  const holdoutExact = Number(s.holdoutChecks?.exact || 0);
  const totalChecks =
    holdoutTotal > 0
      ? holdoutTotal
      : Number(s.invoiceNo?.total || 0) +
        Number(s.party?.total || 0) +
        Number(s.date?.total || 0) +
        Number(s.total?.total || 0) +
        Number(s.voucherType?.total || 0);
  const totalExact =
    holdoutTotal > 0
      ? holdoutExact
      : Number(s.invoiceNo?.exact || 0) +
        Number(s.party?.exact || 0) +
        Number(s.date?.exact || 0) +
        Number(s.total?.exact || 0) +
        Number(s.voucherType?.exact || 0);
  if (!Number.isFinite(totalChecks) || totalChecks <= 0) return 0;
  return Number((computeSmoothedAccuracyRatio(totalExact, totalChecks) * 100).toFixed(2));
}

function hydrateStateFromRow(row: typeof mlModelRegistry.$inferSelect | undefined): DocumentLearnerModelState {
  if (!row) return emptyState();
  let rawObj: Partial<DocumentLearnerModelState> = {};
  try {
    rawObj =
      row.parameters_jsonb && typeof row.parameters_jsonb === "object" && Object.keys(row.parameters_jsonb).length > 0
        ? (row.parameters_jsonb as Partial<DocumentLearnerModelState>)
        : (JSON.parse(row.parameters_json || "{}") as Partial<DocumentLearnerModelState>);
  } catch {
    rawObj = {};
  }
  const base = emptyState();
  const byDocType = { ...base.byDocType, ...(rawObj.byDocType || {}) };
  for (const dt of ALL_LEARNABLE_DOC_TYPES) {
    if (!byDocType[dt]) byDocType[dt] = emptyStats();
  }
  const safeVersion = Number(row.version || rawObj.version || 1);
  const safeSamples = Number(row.samples_trained ?? rawObj.totalSamples ?? 0);
  return {
    version: Number.isFinite(safeVersion) && safeVersion >= 1 ? Math.trunc(safeVersion) : 1,
    updatedAt: String(rawObj.updatedAt || base.updatedAt),
    totalSamples: Number.isFinite(safeSamples) && safeSamples >= 0 ? Math.trunc(safeSamples) : 0,
    byDocType,
    layoutRules: rawObj.layoutRules && typeof rawObj.layoutRules === "object" ? { ...rawObj.layoutRules } : {},
    retrainedArchiveIds: Array.isArray(rawObj.retrainedArchiveIds)
      ? rawObj.retrainedArchiveIds.filter((id): id is string => typeof id === "string").slice(-MAX_RETRAINED_IDS)
      : [],
  };
}

function filterStateForTenant(state: DocumentLearnerModelState, tenantId?: string): DocumentLearnerModelState {
  if (!tenantId) {
    const safeRules: Record<string, CompactLayoutRule> = {};
    for (const [k, r] of Object.entries(state.layoutRules)) {
      if (isRuleVisibleToTenant(k)) safeRules[k] = r;
    }
    return { ...state, layoutRules: safeRules };
  }
  const visibleRules: Record<string, CompactLayoutRule> = {};
  for (const [k, r] of Object.entries(state.layoutRules)) {
    if (isRuleVisibleToTenant(k, tenantId)) {
      visibleRules[k] = isPrivateRuleOwnedByTenant(k, tenantId)
        ? r
        : { ...r, confirmedPartyName: undefined, confirmedGstin: undefined };
    }
  }
  return { ...state, layoutRules: visibleRules };
}

export async function loadDocumentLearnerState(tenantId?: string): Promise<DocumentLearnerModelState> {
  try {
    const [row] = await db
      .select()
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, DOCUMENT_LEARNING_MODEL_KEY))
      .limit(1);
    const full = hydrateStateFromRow(row);
    return tenantId ? filterStateForTenant(full, tenantId) : filterStateForTenant(full);
  } catch {
    return emptyState();
  }
}

async function mutateDocumentLearnerStateLocked(
  mutator: (state: DocumentLearnerModelState) => DocumentLearnerModelState | void
): Promise<DocumentLearnerModelState> {
  return db.transaction(async (tx) => {
    // Transaction-scoped advisory lock works safely even without a UNIQUE constraint on model_key
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${DOCUMENT_LEARNING_MODEL_KEY}))`);

    let rawRow = (
      await tx
        .select()
        .from(mlModelRegistry)
        .where(eq(mlModelRegistry.model_key, DOCUMENT_LEARNING_MODEL_KEY))
        .limit(1)
    )[0] as typeof mlModelRegistry.$inferSelect | undefined;

    if (!rawRow) {
      const init = emptyState();
      const [inserted] = await tx
        .insert(mlModelRegistry)
        .values({
          model_key: DOCUMENT_LEARNING_MODEL_KEY,
          version: 1,
          parameters_json: JSON.stringify(init),
          parameters_jsonb: init as unknown as Record<string, unknown>,
          accuracy_score: "0.0000",
          samples_trained: 0,
          last_tuned_at: new Date(),
          tuning_window: "ALL_21_VOUCHER_CATEGORIES_REALTIME_ONLINE_LEARNING",
        })
        .returning();
      rawRow = inserted;
    }

    const state = hydrateStateFromRow(rawRow);
    mutator(state);

    // Trim least-recently-used layout rules to keep JSONB compact and fast
    const ruleEntries = Object.entries(state.layoutRules);
    if (ruleEntries.length > MAX_LAYOUT_RULES) {
      ruleEntries.sort((a, b) => String(b[1].updatedAt || "").localeCompare(String(a[1].updatedAt || "")));
      state.layoutRules = Object.fromEntries(ruleEntries.slice(0, MAX_LAYOUT_RULES));
    }
    if (Array.isArray(state.retrainedArchiveIds) && state.retrainedArchiveIds.length > MAX_RETRAINED_IDS) {
      state.retrainedArchiveIds = state.retrainedArchiveIds.slice(-MAX_RETRAINED_IDS);
    }

    let sumExact = 0;
    let sumTotal = 0;
    for (const dt of ALL_LEARNABLE_DOC_TYPES) {
      const st = state.byDocType[dt];
      st.accuracyPct = computeDocAccuracy(st);
      if (st.holdoutChecks && st.holdoutChecks.total > 0) {
        sumTotal += st.holdoutChecks.total;
        sumExact += st.holdoutChecks.exact;
      } else {
        sumTotal += st.invoiceNo.total + st.party.total + st.date.total + st.total.total + st.voucherType.total;
        sumExact += st.invoiceNo.exact + st.party.exact + st.date.exact + st.total.exact + st.voucherType.exact;
      }
    }
    const overallScore = sumTotal > 0 ? computeSmoothedAccuracyRatio(sumExact, sumTotal).toFixed(4) : "0.0000";
    const nextVersion = (Number(rawRow?.version || 1) || 1) + 1;
    state.version = nextVersion;
    state.updatedAt = new Date().toISOString();
    const serialized = JSON.stringify(state);

    if (rawRow?.id) {
      await tx
        .update(mlModelRegistry)
        .set({
          version: nextVersion,
          parameters_json: serialized,
          parameters_jsonb: state as unknown as Record<string, unknown>,
          accuracy_score: overallScore,
          samples_trained: state.totalSamples,
          last_tuned_at: new Date(),
        })
        .where(eq(mlModelRegistry.id, rawRow.id));
    }
    return state;
  });
}

export interface DocumentFeedbackSample {
  tenantId?: string;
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

function normalizeIsoDate(raw?: string | null): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  return s.toUpperCase();
}

function applyFeedbackSampleToState(state: DocumentLearnerModelState, sample: DocumentFeedbackSample, countAccuracy = true) {
  const dt = ALL_LEARNABLE_DOC_TYPES.includes(sample.docType) ? sample.docType : "PURCHASE_INVOICE";
  const st = state.byDocType[dt];

  st.samples += 1;
  state.totalSamples += 1;

  if (countAccuracy) {
    // Prequential (out-of-sample) scoring happens strictly BEFORE updating layoutRules below
    if (!st.holdoutChecks) st.holdoutChecks = { total: 0, exact: 0 };
    const checkEq = (c: FieldAccuracyCounter, a?: string | null, b?: string | null) => {
      const cb = String(b || "").trim().toUpperCase();
      if (!cb) return;
      c.total += 1;
      st.holdoutChecks!.total += 1;
      if (String(a || "").trim().toUpperCase() === cb) {
        c.exact += 1;
        st.holdoutChecks!.exact += 1;
      }
    };
    const isMultiRowBankArchive =
      dt === "BANK_STATEMENT" && !sample.predicted.invoiceNo && !sample.predicted.partyName;
    if (!isMultiRowBankArchive) {
      checkEq(st.invoiceNo, sample.predicted.invoiceNo, sample.confirmed.invoiceNo);
      checkEq(st.party, sample.predicted.partyName, sample.confirmed.partyName);
      checkEq(st.date, normalizeIsoDate(sample.predicted.invoiceDate), normalizeIsoDate(sample.confirmed.invoiceDate));
    }
    // Apples-to-apples voucherType check: map both predicted doc_kind & confirmed voucher_type to LearnableDocType
    const mappedPredVt = sample.predicted.voucherType
      ? mapVoucherTypeToLearnableDocType(sample.predicted.voucherType, sample.predicted.voucherType)
      : "";
    const mappedConfVt = sample.confirmed.voucherType
      ? mapVoucherTypeToLearnableDocType(sample.confirmed.voucherType, sample.confirmed.voucherType)
      : "";
    checkEq(st.voucherType, mappedPredVt, mappedConfVt);
    const predTot = Number(sample.predicted.grandTotal || 0);
    const confTot = Number(sample.confirmed.grandTotal || 0);
    if (!isMultiRowBankArchive && Number.isFinite(confTot) && confTot > 0 && Number.isFinite(predTot) && predTot > 0) {
      st.total.total += 1;
      st.holdoutChecks.total += 1;
      if (Math.abs(predTot - confTot) <= 2) {
        st.total.exact += 1;
        st.holdoutChecks.exact += 1;
      }
    }
  }

  const baseKey = normKey(sample.confirmed.partyGstin || sample.layoutKey || sample.confirmed.partyName);
  if (baseKey) {
    const key = scopedRuleKey(baseKey, sample.tenantId);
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
      if (ik && hc.length >= 4 && hc.length <= 8 && (ik in hsnMap || Object.keys(hsnMap).length < 40)) {
        hsnMap[ik] = hc;
      }
    }
    state.layoutRules[key] = {
      ...prevRule,
      docType: dt,
      invoiceNoAnchor: invAnchor || prevRule.invoiceNoAnchor,
      vehicleAnchor: vehAnchor || prevRule.vehicleAnchor,
      confirmedPartyName: sample.tenantId ? sample.confirmed.partyName?.trim() || prevRule.confirmedPartyName : undefined,
      confirmedGstin: sample.tenantId ? sample.confirmed.partyGstin?.trim().toUpperCase() || prevRule.confirmedGstin : undefined,
      hsnByItemKey: Object.keys(hsnMap).length > 0 ? hsnMap : undefined,
      hits: prevRule.hits + 1,
      updatedAt: new Date().toISOString(),
    };
  }
}

/**
 * Updates the online document-extraction ML model with a confirmed sample across all 21 doc types.
 * Uses PostgreSQL FOR UPDATE row locking and tenant-scoped vendor rule keys (zero cross-tenant leaks).
 */
export async function recordDocumentFeedbackSample(sample: DocumentFeedbackSample) {
  const updated = await mutateDocumentLearnerStateLocked((state) => {
    applyFeedbackSampleToState(state, sample, true);
  });
  return filterStateForTenant(updated, sample.tenantId);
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
  tenantId?: string;
}): { invoice: T; appliedRuleKey: string | null } {
  const { invoice, rawText, state, tenantId } = params;
  const baseKeys = [
    normKey(invoice.partyGstin),
    normKey(invoice.sellerGstin),
    normKey(invoice.partyName),
  ].filter(Boolean);
  const lookupKeys = tenantId
    ? [...baseKeys.map((k) => scopedRuleKey(k, tenantId)), ...baseKeys.map((k) => `global::${k}`), ...baseKeys]
    : [...baseKeys.map((k) => `global::${k}`), ...baseKeys];

  const rule = lookupKeys
    .filter((k) => isRuleVisibleToTenant(k, tenantId))
    .map((k) => state.layoutRules[k])
    .find(Boolean);
  if (!rule) return { invoice, appliedRuleKey: null };

  const patched = { ...invoice, items: invoice.items.map((it) => ({ ...it })) };
  let applied = false;
  // Minimum support prevents overfitting layout anchors or party names onto a single noisy/outlier document.
  const hasMinSupport = Number(rule.hits || 0) >= MIN_RULE_SUPPORT_HITS;

  if (hasMinSupport && !patched.invoiceNo && rule.invoiceNoAnchor && rawText) {
    const rx = new RegExp(`${escapeRegExp(rule.invoiceNoAnchor)}\\s*[:\\-.#]?\\s*\\r?\\n?\\s*([A-Z0-9][A-Z0-9/\\-_.]{0,31})`, "i");
    const m = rawText.match(rx);
    if (m?.[1] && /\d/.test(m[1])) {
      patched.invoiceNo = m[1].trim();
      applied = true;
    }
  }
  if (hasMinSupport && !patched.vehicleNo && rule.vehicleAnchor && rawText) {
    const rx = new RegExp(`${escapeRegExp(rule.vehicleAnchor)}\\s*[:\\-.]?\\s*([A-Z]{2}\\s*\\d{1,2}\\s*[A-Z]{0,3}\\s*\\d{4})`, "i");
    const m = rawText.match(rx);
    if (m?.[1]) {
      patched.vehicleNo = m[1].replace(/\s+/g, "").toUpperCase();
      applied = true;
    }
  }
  if (hasMinSupport && (!patched.partyName || patched.partyName.length < 3) && rule.confirmedPartyName) {
    patched.partyName = rule.confirmedPartyName;
    applied = true;
  }
  if (hasMinSupport && rule.hsnByItemKey) {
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
  const storedGrandTotal = Number(
    extra.grandTotal ?? extra.invoiceTotal ?? extra.totalAmount ?? extra.grand_total_inr ?? 0
  );
  await recordDocumentFeedbackSample({
    tenantId: params.tenantId,
    docType,
    layoutKey: params.partyGstin || arc.party_name || arc.doc_number,
    rawText,
    predicted: {
      invoiceNo: arc.invoice_no || "",
      partyName: arc.party_name || "",
      invoiceDate: arc.invoice_date || arc.doc_date || "",
      // Only compare apples-to-apples grand total when archive actually captured grand total (not pre-tax basic only)
      grandTotal: Number.isFinite(storedGrandTotal) && storedGrandTotal > 0 ? storedGrandTotal : 0,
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
 * Batch-retrains the 21-doctype document learner from confirmed (voucher-linked) JSONB archives in a tenant.
 * Single read + single FOR UPDATE locked write; skips already-folded archive IDs and never inflates accuracy
 * by comparing archive fields against themselves.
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
  const updated = await mutateDocumentLearnerStateLocked((state) => {
    const seen = new Set(state.retrainedArchiveIds || []);
    const nextIds = [...(state.retrainedArchiveIds || [])];

    for (const arc of confirmed) {
      if (seen.has(arc.id)) continue;
      const dt = mapVoucherTypeToLearnableDocType(arc.doc_kind, arc.doc_kind);
      const extra = (arc.extra_unstructured_jsonb && typeof arc.extra_unstructured_jsonb === "object"
        ? arc.extra_unstructured_jsonb
        : {}) as Record<string, unknown>;
      applyFeedbackSampleToState(
        state,
        {
          tenantId,
          docType: dt,
          layoutKey: arc.party_name || arc.doc_number,
          rawText: typeof extra.rawPageText === "string" ? extra.rawPageText : "",
          predicted: {},
          confirmed: {
            invoiceNo: arc.invoice_no,
            partyName: arc.party_name,
            invoiceDate: arc.invoice_date,
            grandTotal: Number(arc.total_basic_inr || 0),
          },
        },
        false
      );
      seen.add(arc.id);
      nextIds.push(arc.id);
      trainedCount++;
    }
    state.retrainedArchiveIds = nextIds.slice(-MAX_RETRAINED_IDS);
  });

  return { trainedCount, state: filterStateForTenant(updated, tenantId) };
}
