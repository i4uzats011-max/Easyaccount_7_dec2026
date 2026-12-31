/**
 * ML Duplicate Entry Detector (Purchases, Import BOE, Sales, CN/DN, Payments, Receipts)
 *
 * Architecture:
 *   - 7 interpretable numeric features -> L2-regularized Logistic Regression (Sigmoid probability 0..1)
 *   - Deterministic statutory blocks stay in `duplicate-purchase-guard.ts` (separation of law vs learned weights!)
 *   - Anti-Overfitting Guard:
 *       * L2 penalty (lambda = 0.05) + bounded weight clamps (no memorization)
 *       * Minimum support gate before updating production weights from user labels
 *       * Always evaluates held-out validation split via `evaluateHeldOutOverfitGuard` & Bayesian smoothing
 *         (never emits fabricated 0.9950 saturation!)
 */

import {
  computeBayesianSmoothedAccuracy,
  evaluateHeldOutOverfitGuard,
  type AntiOverfitEvaluation,
} from "./ml-anti-overfit";
import {
  normalizeBoeForDedupe,
  normalizeDocRefForDedupe,
  normalizePartyForDedupe,
  type ExistingVoucherRef,
} from "./duplicate-purchase-guard";

export interface DuplicateFeatureVector {
  refSim: number;       // 0..1 normalized invoice/bill no similarity
  boeExact: number;     // 0 or 1 normalized BOE match
  gstinExact: number;   // 0 or 1 exact 15-char GSTIN match
  partySim: number;     // 0..1 token/edit similarity on normalized party name
  amtProx: number;      // 0..1 exponential amount proximity
  dateProx: number;     // 0..1 date closeness (1 = same day, decays over 30d)
  blOrNarrSim: number;  // 0..1 BL/AWB exact match or narration token Jaccard
}

export interface DuplicateMlWeights {
  bias: number;
  refSim: number;
  boeExact: number;
  gstinExact: number;
  partySim: number;
  amtProx: number;
  dateProx: number;
  blOrNarrSim: number;
}

export type DuplicateRiskBand = "HIGH_RISK_DUPLICATE" | "LIKELY_DUPLICATE_REVIEW" | "LOW_RISK";

export interface DuplicateMlMatchResult {
  probability: number; // 0..1
  riskBand: DuplicateRiskBand;
  features: DuplicateFeatureVector;
  reasons: string[];
  peer: ExistingVoucherRef;
}

export interface LabeledDuplicatePair {
  features: DuplicateFeatureVector;
  isDuplicate: 0 | 1;
  createdAt?: string;
}

export interface DuplicateMlModelState {
  modelKey: string;
  version: number;
  weights: DuplicateMlWeights;
  trainedOnLabels: number;
  antiOverfit: AntiOverfitEvaluation;
  lastTrainedAt: string;
  source: "DEFAULT_STATUTORY_PRIOR" | "USER_LABELED_SGD";
}

export const DEFAULT_DUPLICATE_ML_WEIGHTS: DuplicateMlWeights = {
  bias: -6.6,
  refSim: 4.8,
  boeExact: 6.8,
  gstinExact: 1.2,
  partySim: 1.6,
  amtProx: 2.5,
  dateProx: 2.0,
  blOrNarrSim: 2.1,
};

function sigmoid(z: number): number {
  const clamped = Math.max(-25, Math.min(25, z));
  return 1 / (1 + Math.exp(-clamped));
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const maxLen = 40;
  const s = a.slice(0, maxLen);
  const t = b.slice(0, maxLen);
  let prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    const cur = [i];
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[t.length];
}

function strSim(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 0;
  return Number(Math.max(0, 1 - levenshtein(a, b) / maxLen).toFixed(4));
}

function tokenJaccard(a: string, b: string): number {
  const tokA = new Set(a.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length >= 3));
  const tokB = new Set(b.toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length >= 3));
  if (tokA.size === 0 || tokB.size === 0) return 0;
  let inter = 0;
  for (const t of tokA) if (tokB.has(t)) inter += 1;
  const union = tokA.size + tokB.size - inter;
  return union > 0 ? Number((inter / union).toFixed(4)) : 0;
}

function isoMs(raw: string | null | undefined): number | null {
  const s = String(raw || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const ms = new Date(`${s}T00:00:00Z`).getTime();
  return Number.isNaN(ms) ? null : ms;
}

export function extractDuplicateFeatures(
  a: {
    voucherType: string;
    partyName: string;
    partyGstin?: string | null;
    supplierInvoiceNo?: string | null;
    supplierInvoiceDate?: string | null;
    billOfEntryNo?: string | null;
    billOfEntryDate?: string | null;
    billOfLadingNo?: string | null;
    postingDate: string;
    totalAmount?: string | number | null;
    narration?: string | null;
  },
  b: ExistingVoucherRef & { narration?: string | null }
): DuplicateFeatureVector {
  const refA = normalizeDocRefForDedupe(a.supplierInvoiceNo);
  const refB = normalizeDocRefForDedupe(b.supplier_invoice_no);
  let refSim = refA && refB ? strSim(refA, refB) : 0;
  // Prevent generic shared prefixes ("INV", "BILL") from making distinct monthly bill numbers (INV-42 vs INV-109) look 50% alike
  if (refA && refB && refA !== refB) {
    const numA = refA.match(/(\d+)$/)?.[1]?.replace(/^0+/, "") || "";
    const numB = refB.match(/(\d+)$/)?.[1]?.replace(/^0+/, "") || "";
    const preA = refA.slice(0, refA.length - (refA.match(/(\d+)$/)?.[1]?.length || 0));
    const preB = refB.slice(0, refB.length - (refB.match(/(\d+)$/)?.[1]?.length || 0));
    if (numA && numB && preA === preB && numA !== numB && levenshtein(numA, numB) > 1) {
      refSim = Math.min(refSim, 0.15);
    }
  }

  const boeA = normalizeBoeForDedupe(a.billOfEntryNo);
  const boeB = normalizeBoeForDedupe(b.bill_of_entry_no);
  const boeExact = boeA.length >= 4 && boeB.length >= 4 && boeA === boeB ? 1 : 0;

  const gA = String(a.partyGstin || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const gB = String(b.party_gstin || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const gstinExact = gA.length === 15 && gB.length === 15 && gA === gB ? 1 : 0;

  const pA = normalizePartyForDedupe(a.partyName);
  const pB = normalizePartyForDedupe(b.party_name);
  const partySim =
    pA && pB
      ? Math.max(strSim(pA, pB), tokenJaccard(a.partyName || "", b.party_name || ""))
      : 0;

  const amtA = Math.abs(Number(a.totalAmount || 0));
  const amtB = Math.abs(Number(b.total_amount || 0));
  let amtProx = 0;
  if (amtA > 0 && amtB > 0) {
    const absDiff = Math.abs(amtA - amtB);
    if (absDiff <= 1.0) amtProx = 1;
    else {
      const pctDiff = absDiff / Math.max(amtA, amtB);
      amtProx = Number(Math.exp(-pctDiff * 18).toFixed(4)); // ~0.83 at 1% diff, ~0.16 at 10% diff
    }
  }

  const msA = isoMs(a.billOfEntryDate || a.supplierInvoiceDate || a.postingDate);
  const msB = isoMs(b.bill_of_entry_date || b.supplier_invoice_date || b.posting_date);
  let dateProx = 0;
  if (msA !== null && msB !== null) {
    const days = Math.abs(msA - msB) / 86400000;
    if (days <= 0.5) dateProx = 1;
    else if (days <= 90) dateProx = Number(Math.exp(-days / 12).toFixed(4));
  }

  const blA = normalizeDocRefForDedupe(a.billOfLadingNo);
  const blB = normalizeDocRefForDedupe(b.bill_of_lading_no);
  const blExact = blA.length >= 6 && blB.length >= 6 && blA === blB ? 1 : 0;
  const narrJac = tokenJaccard(a.narration || "", b.narration || "");
  const blOrNarrSim = Math.max(blExact, narrJac);

  return {
    refSim,
    boeExact,
    gstinExact,
    partySim,
    amtProx,
    dateProx,
    blOrNarrSim,
  };
}

export function predictDuplicateProbability(
  features: DuplicateFeatureVector,
  weights: DuplicateMlWeights = DEFAULT_DUPLICATE_ML_WEIGHTS
): number {
  const z =
    weights.bias +
    weights.refSim * features.refSim +
    weights.boeExact * features.boeExact +
    weights.gstinExact * features.gstinExact +
    weights.partySim * features.partySim +
    weights.amtProx * features.amtProx +
    weights.dateProx * features.dateProx +
    weights.blOrNarrSim * features.blOrNarrSim;
  return Number(sigmoid(z).toFixed(4));
}

function classifyBand(prob: number): DuplicateRiskBand {
  if (prob >= 0.85) return "HIGH_RISK_DUPLICATE";
  if (prob >= 0.62) return "LIKELY_DUPLICATE_REVIEW";
  return "LOW_RISK";
}

function explainFeatures(f: DuplicateFeatureVector): string[] {
  const reasons: string[] = [];
  if (f.boeExact === 1) reasons.push("Exact BOE No. match");
  if (f.refSim >= 0.99) reasons.push("Bill/Inv# exact match");
  else if (f.refSim >= 0.72) reasons.push(`Similar Bill/Inv# (${Math.round(f.refSim * 100)}%)`);
  if (f.gstinExact === 1) reasons.push("Same GSTIN");
  if (f.partySim >= 0.78) reasons.push(`Party similarity ${Math.round(f.partySim * 100)}%`);
  if (f.amtProx >= 0.95) reasons.push("Amount match (~exact)");
  else if (f.amtProx >= 0.65) reasons.push(`Close amount (${Math.round(f.amtProx * 100)}%)`);
  if (f.dateProx >= 0.99) reasons.push("Same date");
  else if (f.dateProx >= 0.65) reasons.push("Close dates");
  if (f.blOrNarrSim >= 0.99) reasons.push("Same BL/AWB No.");
  else if (f.blOrNarrSim >= 0.45) reasons.push("Similar narration/ref");
  return reasons;
}

export function scoreCandidateAgainstPeers(
  candidate: Parameters<typeof extractDuplicateFeatures>[0] & { excludeVoucherId?: string },
  peers: Array<ExistingVoucherRef & { narration?: string | null }>,
  weights: DuplicateMlWeights = DEFAULT_DUPLICATE_ML_WEIGHTS,
  minProbability = 0.62
): DuplicateMlMatchResult | null {
  const candType = candidate.voucherType.toUpperCase();
  let best: DuplicateMlMatchResult | null = null;
  for (const peer of peers) {
    if (candidate.excludeVoucherId && peer.id === candidate.excludeVoucherId) continue;
    // Compare within same voucher direction family (inward vs outward)
    const isInward = (t: string) => ["PURCHASE", "EXPENSE", "DEBIT_NOTE", "JOURNAL", "PAYMENT"].includes(t.toUpperCase());
    if (isInward(candType) !== isInward(peer.voucher_type)) continue;
    const features = extractDuplicateFeatures(candidate, peer);
    // Quick skip when completely unrelated
    if (features.boeExact === 0 && features.refSim < 0.55 && features.amtProx < 0.55) continue;
    // Avoid flagging identical recurring party expenses with totally different bill refs & distant dates
    if (features.boeExact === 0 && features.refSim < 0.35 && features.dateProx < 0.6) continue;
    const prob = predictDuplicateProbability(features, weights);
    if (prob < minProbability) continue;
    if (!best || prob > best.probability) {
      best = {
        probability: prob,
        riskBand: classifyBand(prob),
        features,
        reasons: explainFeatures(features),
        peer,
      };
    }
  }
  return best;
}

/**
 * Pure L2-regularized Logistic Regression SGD trainer (deterministic order, bounded weights).
 */
function fitLogisticWeights(samples: LabeledDuplicatePair[], epochs = 140, lr = 0.18, lambda = 0.05): DuplicateMlWeights {
  const w: DuplicateMlWeights = { ...DEFAULT_DUPLICATE_ML_WEIGHTS };
  const keys: Array<keyof Omit<DuplicateMlWeights, "bias">> = [
    "refSim",
    "boeExact",
    "gstinExact",
    "partySim",
    "amtProx",
    "dateProx",
    "blOrNarrSim",
  ];
  for (let ep = 0; ep < epochs; ep++) {
    const gBias = { v: 0 };
    const grads: Record<string, number> = {};
    for (const k of keys) grads[k] = 0;
    const n = Math.max(1, samples.length);
    for (const s of samples) {
      const p = predictDuplicateProbability(s.features, w);
      const err = p - s.isDuplicate;
      gBias.v += err / n;
      for (const k of keys) {
        grads[k] += (err * s.features[k]) / n;
      }
    }
    w.bias = Math.max(-9, Math.min(-1.5, w.bias - lr * gBias.v));
    for (const k of keys) {
      const next = w[k] - lr * (grads[k] + lambda * (w[k] - DEFAULT_DUPLICATE_ML_WEIGHTS[k]));
      w[k] = Number(Math.max(0.1, Math.min(8.0, next)).toFixed(4));
    }
  }
  w.bias = Number(w.bias.toFixed(4));
  return w;
}

/**
 * Trains L2-regularized Duplicate-Entry ML weights with strict held-out k-fold anti-overfit evaluation.
 * Requires >= 12 labeled pairs before replacing default statutory prior weights.
 */
export function trainDuplicateEntryMlModel(
  samples: LabeledDuplicatePair[],
  priorVersion = 0,
  modelKey = "duplicate_entry_ml"
): DuplicateMlModelState {
  const minSupport = 12;
  if (samples.length < minSupport) {
    const evalDefault = evaluateHeldOutOverfitGuard({
      samples,
      isCorrect: (s) => {
        const pred = predictDuplicateProbability(s.features, DEFAULT_DUPLICATE_ML_WEIGHTS) >= 0.62 ? 1 : 0;
        return pred === s.isDuplicate;
      },
      minSamplesForTrust: minSupport,
    });
    return {
      modelKey,
      version: Math.max(1, priorVersion),
      weights: { ...DEFAULT_DUPLICATE_ML_WEIGHTS },
      trainedOnLabels: samples.length,
      antiOverfit: {
        ...evalDefault,
        bayesianSmoothedValAcc: computeBayesianSmoothedAccuracy(
          samples.filter((s) => (predictDuplicateProbability(s.features, DEFAULT_DUPLICATE_ML_WEIGHTS) >= 0.62 ? 1 : 0) === s.isDuplicate).length,
          samples.length,
          0.74,
          14,
          0.96
        ),
      },
      lastTrainedAt: new Date().toISOString(),
      source: "DEFAULT_STATUTORY_PRIOR",
    };
  }

  const fullWeights = fitLogisticWeights(samples);
  const foldEval = evaluateHeldOutOverfitGuard<LabeledDuplicatePair>({
    samples,
    folds: 5,
    minSamplesForTrust: minSupport,
    isCorrect: (sample, trainSet) => {
      const fw = fitLogisticWeights(trainSet, 80, 0.2, 0.06);
      const pred = predictDuplicateProbability(sample.features, fw) >= 0.62 ? 1 : 0;
      return pred === sample.isDuplicate;
    },
    trainHit: (sample) => {
      const pred = predictDuplicateProbability(sample.features, fullWeights) >= 0.62 ? 1 : 0;
      return pred === sample.isDuplicate;
    },
  });

  return {
    modelKey,
    version: priorVersion + 1,
    weights: foldEval.overfitRisk === "HIGH" ? { ...DEFAULT_DUPLICATE_ML_WEIGHTS } : fullWeights,
    trainedOnLabels: samples.length,
    antiOverfit: foldEval,
    lastTrainedAt: new Date().toISOString(),
    source: foldEval.overfitRisk === "HIGH" ? "DEFAULT_STATUTORY_PRIOR" : "USER_LABELED_SGD",
  };
}
