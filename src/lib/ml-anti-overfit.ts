/**
 * Anti-Overfitting Guardrails & Cross-Statute ML Workflow Engines
 * Covers Tasks 11–20:
 *   - Held-out k-fold validation & Bayesian shrinkage (kills fake 0.9950 saturation!)
 *   - Task 12: Income Tax ITR Workflow readiness
 *   - Task 13: Audit Report (3CA/3CB/3CD & Schedule III) readiness
 *   - Task 14: TDS Workflow (Recording -> Filing) compliance
 *   - Task 15: Cross-Tax Coordination (GST <-> Income Tax <-> TDS)
 *   - Task 16: Payroll Statutory Workflow (EPF, ESI, Gratuity, Bonus)
 *   - Task 17: Customs + GST + Income Tax Import/Export rules
 *   - Task 19: Banking transaction deduplication fingerprint & BRS scoring
 *   - Task 20: Ledger matching with safe confidence thresholds (never auto-delete!)
 */

export type OverfitRiskLevel = "LOW" | "MODERATE" | "HIGH" | "INSUFFICIENT_DATA";

export interface AntiOverfitEvaluation {
  trainAccuracy: number;
  valAccuracy: number;
  generalizationGap: number;
  overfitRisk: OverfitRiskLevel;
  underfitRisk: boolean;
  sampleSupportOk: boolean;
  totalSamples: number;
  bayesianSmoothedValAcc: number;
  recommendedAction: string;
}

export function computeBayesianSmoothedAccuracy(
  exactMatches: number,
  totalSamples: number,
  prior = 0.72,
  alpha = 12,
  maxCap = 0.985
): number {
  const n = Math.max(0, Number(totalSamples) || 0);
  const k = Math.max(0, Math.min(n, Number(exactMatches) || 0));
  const raw = (k + alpha * prior) / (n + alpha);
  return Number(Math.min(maxCap, Math.max(0.05, raw)).toFixed(4));
}

/**
 * Deterministic k-fold / holdout anti-overfitting evaluator.
 * Flags HIGH risk when generalizationGap (train - val) > 0.10, or underfitting when val < 0.70.
 */
export function evaluateHeldOutOverfitGuard<T>(params: {
  samples: T[];
  isCorrect: (sample: T, trainSet: T[]) => boolean;
  trainHit?: (sample: T) => boolean;
  folds?: number;
  minSamplesForTrust?: number;
}): AntiOverfitEvaluation {
  const n = params.samples.length;
  const minSamples = params.minSamplesForTrust ?? 15;
  if (n < 4) {
    return {
      trainAccuracy: 0,
      valAccuracy: 0,
      generalizationGap: 0,
      overfitRisk: "INSUFFICIENT_DATA",
      underfitRisk: true,
      sampleSupportOk: false,
      totalSamples: n,
      bayesianSmoothedValAcc: computeBayesianSmoothedAccuracy(0, 0),
      recommendedAction: `Need at least ${minSamples} verified samples before trusting learned weights; keep deterministic statutory rules active.`,
    };
  }
  const k = Math.max(2, Math.min(params.folds ?? 5, n));
  let valHits = 0;
  let trainHits = 0;
  let trainTotal = 0;

  for (let f = 0; f < k; f++) {
    const valSet: T[] = [];
    const trainSet: T[] = [];
    for (let i = 0; i < n; i++) {
      if (i % k === f) valSet.push(params.samples[i]);
      else trainSet.push(params.samples[i]);
    }
    for (const s of valSet) {
      if (params.isCorrect(s, trainSet)) valHits += 1;
    }
    for (const s of trainSet) {
      trainTotal += 1;
      if (params.trainHit ? params.trainHit(s) : params.isCorrect(s, trainSet)) trainHits += 1;
    }
  }

  const valAcc = Number((valHits / Math.max(1, n)).toFixed(4));
  const trainAcc = Number((trainHits / Math.max(1, trainTotal)).toFixed(4));
  const gap = Number((trainAcc - valAcc).toFixed(4));
  const smoothed = computeBayesianSmoothedAccuracy(valHits, n);
  const sampleSupportOk = n >= minSamples;
  const overfitRisk: OverfitRiskLevel = !sampleSupportOk
    ? "INSUFFICIENT_DATA"
    : gap > 0.12
      ? "HIGH"
      : gap > 0.06
        ? "MODERATE"
        : "LOW";
  const underfitRisk = valAcc < 0.7;

  const recommendedAction =
    overfitRisk === "HIGH"
      ? "High overfitting detected (train - val > 12%): increase regularization / min_rule_hits, prune rare vendor-specific memorization, and rely on statutory rule floors."
      : underfitRisk
        ? "Underfitting detected (held-out val < 70%): add diverse real training samples & tune extraction features."
        : !sampleSupportOk
          ? `Collect more verified samples (${n}/${minSamples}) before removing fallback rules.`
          : "Healthy generalization — continue monitoring prequential out-of-sample drift.";

  return {
    trainAccuracy: trainAcc,
    valAccuracy: valAcc,
    generalizationGap: gap,
    overfitRisk,
    underfitRisk,
    sampleSupportOk,
    totalSamples: n,
    bayesianSmoothedValAcc: smoothed,
    recommendedAction,
  };
}

// ==================== TASK 14: TDS WORKFLOW ENGINE (RECORDING -> FILING) ====================
export interface TdsWorkflowCheckResult {
  applicable: boolean;
  suggestedSection: string;
  suggestedRatePct: number;
  expectedTdsInr: number;
  shortfallInr: number;
  disallowance40aiaRiskInr: number;
  alerts: string[];
}

export function evaluateTdsWorkflowCompliance(input: {
  narration: string;
  amount: number;
  tdsDeducted: number;
  hasPan: boolean;
  fyCumulativeWithParty?: number;
  challanLinked?: boolean;
  isNonResident?: boolean;
}): TdsWorkflowCheckResult {
  const txt = (input.narration || "").toLowerCase();
  const amt = Number(input.amount) || 0;
  const cum = Number(input.fyCumulativeWithParty ?? amt);
  const alerts: string[] = [];
  let sec = "";
  let rate = 0;

  if (input.isNonResident) {
    sec = "195";
    rate = input.hasPan ? 10 : 20;
    alerts.push("Non-resident payment: verify DTAA, TRC, Form 15CA/15CB & Sec 195 deduction before remittance.");
  } else if (/\b(audit|legal|consult|professional|technical|architect|software\s*dev)\b/.test(txt) && cum > 50000) {
    sec = "194J";
    rate = /\btechnical|call\s*cent/i.test(txt) ? 2 : 10;
  } else if (/\b(rent|lease)\b/.test(txt) && cum > 600000) {
    sec = "194I";
    rate = /\bmachinery|plant|equipment/i.test(txt) ? 2 : 10;
  } else if (/\b(commission|brokerage)\b/.test(txt) && cum > 20000) {
    sec = "194H";
    rate = 2;
  } else if (/\b(contractor|freight|transport|labour|job\s*work|repair|amc)\b/.test(txt) && (amt > 30000 || cum > 100000)) {
    sec = "194C";
    rate = 2;
  } else if (/\b(purchase\s*of\s*goods|goods\s*purchase)\b/.test(txt) && cum > 5000000) {
    sec = "194Q";
    rate = input.hasPan ? 0.1 : 5;
  }

  if (sec && !input.hasPan && sec !== "194Q" && sec !== "195") {
    rate = Math.max(rate, 20);
    alerts.push(`Sec 206AA: Missing PAN — elevated 20% TDS rate applies under ${sec}.`);
  }

  const expected = Number(((amt * rate) / 100).toFixed(2));
  const shortfall = Number(Math.max(0, expected - (Number(input.tdsDeducted) || 0)).toFixed(2));
  if (sec && shortfall > 1) {
    alerts.push(`TDS Shortfall ₹${shortfall.toFixed(2)} under Sec ${sec} (${rate}%) — Sec 40(a)(ia) 30% expense disallowance & Sec 201 interest risk.`);
  }
  if (Number(input.tdsDeducted) > 0 && input.challanLinked === false) {
    alerts.push("TDS deducted but challan not linked — required before 24Q/26Q/27Q FVU filing.");
  }

  return {
    applicable: Boolean(sec),
    suggestedSection: sec || "NA",
    suggestedRatePct: rate,
    expectedTdsInr: expected,
    shortfallInr: shortfall,
    disallowance40aiaRiskInr: sec && shortfall > 1 ? Number((amt * (input.isNonResident ? 1 : 0.3)).toFixed(2)) : 0,
    alerts,
  };
}

// ==================== TASK 12: INCOME TAX ITR WORKFLOW ENGINE ====================
export interface IncomeTaxWorkflowResult {
  itrReadinessScore: number;
  blockers: string[];
  warnings: string[];
  estimatedDisallowanceInr: number;
}

export function evaluateIncomeTaxWorkflowReadiness(input: {
  cashExpensesAbove10kCount: number;
  cashExpensesAbove10kInr: number;
  cashReceiptsAbove2LCount: number;
  msmeOverdue43bhInr: number;
  undeductedTdsExpenseInr: number;
  missingPanPartyCount: number;
  unlinkedTdsChallanCount: number;
  ais26asDiffInr: number;
}): IncomeTaxWorkflowResult {
  const blockers: string[] = [];
  const warnings: string[] = [];
  let dis = 0;

  if (input.cashExpensesAbove10kCount > 0) {
    dis += input.cashExpensesAbove10kInr;
    blockers.push(`Sec 40A(3): ${input.cashExpensesAbove10kCount} cash expense(s) > ₹10,000 (₹${input.cashExpensesAbove10kInr.toFixed(2)}) — 100% disallowance.`);
  }
  if (input.cashReceiptsAbove2LCount > 0) {
    blockers.push(`Sec 269ST: ${input.cashReceiptsAbove2LCount} cash receipt(s) >= ₹2,00,000 — 100% penalty risk u/s 271DA.`);
  }
  if (input.msmeOverdue43bhInr > 0) {
    dis += input.msmeOverdue43bhInr;
    blockers.push(`Sec 43B(h): ₹${input.msmeOverdue43bhInr.toFixed(2)} MSME Micro/Small overdue beyond 15/45 days.`);
  }
  if (input.undeductedTdsExpenseInr > 0) {
    dis += input.undeductedTdsExpenseInr * 0.3;
    blockers.push(`Sec 40(a)(ia): ₹${(input.undeductedTdsExpenseInr * 0.3).toFixed(2)} (30%) disallowance risk from undeducted TDS.`);
  }
  if (input.unlinkedTdsChallanCount > 0) {
    warnings.push(`${input.unlinkedTdsChallanCount} TDS deduction(s) without linked challan — verify before ITR & 3CD.`);
  }
  if (input.missingPanPartyCount > 0) {
    warnings.push(`${input.missingPanPartyCount} party master(s) missing PAN.`);
  }
  if (Math.abs(input.ais26asDiffInr) > 100) {
    warnings.push(`AIS/TIS/26AS vs Books variance: ₹${input.ais26asDiffInr.toFixed(2)}.`);
  }

  const penalty = Math.min(100, blockers.length * 18 + warnings.length * 6);
  return {
    itrReadinessScore: Math.max(0, 100 - penalty),
    blockers,
    warnings,
    estimatedDisallowanceInr: Number(dis.toFixed(2)),
  };
}

// ==================== TASK 15: CROSS-TAX COORDINATION (GST <-> IT <-> TDS) ====================
export interface CrossTaxCoordinationResult {
  alignmentScore: number;
  status: "ALIGNED" | "REVIEW_NEEDED" | "CRITICAL_MISMATCH";
  findings: Array<{ statutes: string; severity: "CRITICAL" | "WARNING" | "OK"; message: string; amountDiffInr: number }>;
}

export function evaluateCrossTaxCoordination(input: {
  booksTurnoverInr: number;
  gstr1TurnoverInr: number;
  gstr3bTurnoverInr: number;
  tds26asTurnoverInr: number;
  booksEligibleItcInr: number;
  gstr2bItcInr: number;
  gstExpenseWithoutTdsInr: number;
}): CrossTaxCoordinationResult {
  const findings: CrossTaxCoordinationResult["findings"] = [];
  const d1 = Number((input.booksTurnoverInr - input.gstr1TurnoverInr).toFixed(2));
  const d3b = Number((input.gstr1TurnoverInr - input.gstr3bTurnoverInr).toFixed(2));
  const d26 = Number((input.booksTurnoverInr - input.tds26asTurnoverInr).toFixed(2));
  const dItc = Number((input.booksEligibleItcInr - input.gstr2bItcInr).toFixed(2));

  if (input.gstr1TurnoverInr > 0 && Math.abs(d1) > 100) {
    findings.push({ statutes: "Books ↔ GSTR-1", severity: "WARNING", message: `Turnover gap ₹${d1.toFixed(2)} (explain advances/unbilled/CN in 9C Table 5).`, amountDiffInr: d1 });
  }
  if (input.gstr1TurnoverInr > 0 && input.gstr3bTurnoverInr > 0 && Math.abs(d3b) > 1) {
    findings.push({ statutes: "GSTR-1 ↔ GSTR-3B", severity: "CRITICAL", message: `DRC-01B Risk: Outward turnover gap ₹${d3b.toFixed(2)}.`, amountDiffInr: d3b });
  }
  if (input.gstr2bItcInr > 0 && dItc > 100) {
    findings.push({ statutes: "Books ↔ GSTR-2B", severity: "CRITICAL", message: `DRC-01C Risk: Books ITC exceeds GSTR-2B by ₹${dItc.toFixed(2)}.`, amountDiffInr: dItc });
  }
  if (input.tds26asTurnoverInr > 0 && Math.abs(d26) > 1000) {
    findings.push({ statutes: "Books ↔ Form 26AS/AIS", severity: "WARNING", message: `Income Tax vs Books revenue gap ₹${d26.toFixed(2)}.`, amountDiffInr: d26 });
  }
  if (input.gstExpenseWithoutTdsInr > 0) {
    findings.push({ statutes: "GST ↔ TDS ↔ IT", severity: "WARNING", message: `Expenses ₹${input.gstExpenseWithoutTdsInr.toFixed(2)} have GST ITC claimed without TDS deduction — check Sec 40(a)(ia).`, amountDiffInr: input.gstExpenseWithoutTdsInr });
  }
  if (findings.length === 0) {
    findings.push({ statutes: "GST ↔ IT ↔ TDS", severity: "OK", message: "All available statutory totals are aligned.", amountDiffInr: 0 });
  }

  const crit = findings.filter((f) => f.severity === "CRITICAL").length;
  const warn = findings.filter((f) => f.severity === "WARNING").length;
  const score = Math.max(0, 100 - crit * 25 - warn * 10);
  return {
    alignmentScore: score,
    status: crit > 0 ? "CRITICAL_MISMATCH" : warn > 0 ? "REVIEW_NEEDED" : "ALIGNED",
    findings,
  };
}

// ==================== TASK 16: PAYROLL WORKFLOW (EPF, ESI, GRATUITY, BONUS) ====================
export function evaluatePayrollWorkflowCompliance(input: {
  employeeCount: number;
  monthlyBasicInr: number;
  monthlyGrossInr: number;
  completedYears?: number;
  unpaidEpfEsiPastDue?: boolean;
}) {
  const alerts: string[] = [];
  const epfApplicable = input.employeeCount >= 20;
  const esiApplicable = input.employeeCount >= 10 && input.monthlyGrossInr <= 21000;
  const epfWage = Math.min(15000, Math.max(0, input.monthlyBasicInr));
  const epfEmp = epfApplicable ? Number((epfWage * 0.12).toFixed(2)) : 0;
  const epfEr = epfApplicable ? Number((epfWage * 0.12).toFixed(2)) : 0;
  const esiEmp = esiApplicable ? Number((input.monthlyGrossInr * 0.0075).toFixed(2)) : 0;
  const esiEr = esiApplicable ? Number((input.monthlyGrossInr * 0.0325).toFixed(2)) : 0;
  const yrs = Number(input.completedYears || 0);
  const gratuityEligible = yrs >= 5;
  const gratuityAccrualInr = gratuityEligible ? Number(((input.monthlyBasicInr * 15 * yrs) / 26).toFixed(2)) : 0;
  const bonusEligible = input.employeeCount >= 20 && input.monthlyGrossInr <= 21000;
  const bonusMinInr = bonusEligible ? Number((Math.max(7000, input.monthlyBasicInr) * 0.0833).toFixed(2)) : 0;

  if (input.unpaidEpfEsiPastDue) {
    alerts.push("Sec 36(1)(va): Employee EPF/ESI share unpaid past due date — permanent Income Tax disallowance risk!");
  }
  return {
    epfApplicable,
    epfEmployeeInr: epfEmp,
    epfEmployerInr: epfEr,
    esiApplicable,
    esiEmployeeInr: esiEmp,
    esiEmployerInr: esiEr,
    gratuityEligible,
    gratuityAccrualInr,
    bonusEligible,
    bonusMinMonthlyInr: bonusMinInr,
    alerts,
  };
}

// ==================== TASK 17: CUSTOMS + GST + IT IMPORT/EXPORT ====================
export function evaluateCustomsImportExportCompliance(input: {
  direction: "IMPORT" | "EXPORT";
  boeOrSbNo?: string;
  portCode?: string;
  assessableValueInr?: number;
  bcdInr?: number;
  swsInr?: number;
  caidcInr?: number;
  igstInr?: number;
  hasLut?: boolean;
  isServiceImport?: boolean;
}) {
  const alerts: string[] = [];
  if (!input.boeOrSbNo?.trim()) {
    alerts.push(input.direction === "IMPORT" ? "Missing Bill of Entry (BOE) No. — required for GSTR-2B IMPG Table 4A(1)." : "Missing Shipping Bill No. — required for GSTR-1 Table 6A Export.");
  }
  if (!input.portCode?.trim() || input.portCode.trim().length < 6) {
    alerts.push("Missing/invalid 6-char Customs Port Code (e.g. INDEL4 / INNSA1).");
  }
  if (input.direction === "IMPORT") {
    const bcdPlusCaidc = (Number(input.bcdInr) || 0) + (Number(input.caidcInr) || 0);
    const expectedSws = Number((bcdPlusCaidc * 0.1).toFixed(2));
    if (bcdPlusCaidc > 0 && Math.abs((Number(input.swsInr) || 0) - expectedSws) > 2) {
      alerts.push(`SWS check: expected 10% of (BCD+CAIDC) = ₹${expectedSws.toFixed(2)}, found ₹${Number(input.swsInr || 0).toFixed(2)}.`);
    }
    if (input.isServiceImport) {
      alerts.push("Foreign service import: check GST RCM + TDS Sec 195 + Form 15CA/15CB.");
    }
  } else if (!input.hasLut && Number(input.igstInr || 0) === 0) {
    alerts.push("Export with ₹0 IGST requires valid LUT/Bond (WOPAY) — otherwise pay IGST (WPAY).");
  }
  return { compliant: alerts.length === 0, alerts };
}

// ==================== TASK 13: AUDIT REPORT READINESS ====================
export function evaluateAuditReportReadiness(input: {
  unbalancedVouchers: number;
  missingAttachmentCount: number;
  negativeStockItems: number;
  incompleteMasterCount: number;
  unreconciledGstCount: number;
  unlinkedTdsChallanCount: number;
}) {
  const blockers: string[] = [];
  if (input.unbalancedVouchers > 0) blockers.push(`${input.unbalancedVouchers} unbalanced GL voucher(s) — critical audit failure.`);
  if (input.negativeStockItems > 0) blockers.push(`${input.negativeStockItems} negative-stock item(s) — impacts closing stock & COGS (3CD Clause 35).`);
  if (input.incompleteMasterCount > 0) blockers.push(`${input.incompleteMasterCount} incomplete party/item master(s) (missing GSTIN/PAN/MSME/HSN).`);
  if (input.unreconciledGstCount > 0) blockers.push(`${input.unreconciledGstCount} unreconciled GST row(s).`);
  if (input.unlinkedTdsChallanCount > 0) blockers.push(`${input.unlinkedTdsChallanCount} unlinked TDS challan(s) (3CD Clause 34).`);
  if (input.missingAttachmentCount > 0) blockers.push(`${input.missingAttachmentCount} posted voucher(s) missing source document attachment.`);
  const score = Math.max(
    0,
    100 -
      (input.unbalancedVouchers > 0 ? 40 : 0) -
      (input.negativeStockItems > 0 ? 15 : 0) -
      (input.incompleteMasterCount > 0 ? 10 : 0) -
      (input.unreconciledGstCount > 0 ? 15 : 0) -
      (input.unlinkedTdsChallanCount > 0 ? 10 : 0) -
      (input.missingAttachmentCount > 0 ? 10 : 0)
  );
  return { readinessScore: score, readyForSignOff: blockers.length === 0, blockers };
}

// ==================== TASK 19: BANKING DEDUPLICATION FINGERPRINT ====================
export function buildBankTxDedupeFingerprint(tx: {
  date: string;
  amount: number;
  type: "DR" | "CR";
  utrOrRef?: string;
  narration?: string;
}): string {
  const d = (tx.date || "").slice(0, 10);
  const amt = Math.abs(Number(tx.amount) || 0).toFixed(2);
  const ref = (tx.utrOrRef || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const narr = (tx.narration || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 48);
  return `${d}|${tx.type}|${amt}|${ref || narr}`;
}

// ==================== TASK 20: LEDGER MATCHING ENGINE (SAFE, NEVER AUTO-DELETE) ====================
export interface LedgerMatchCandidate {
  id: string;
  date: string;
  amount: number;
  refNo?: string;
  partyName?: string;
}

export function matchLedgerEntriesWithConfidence(
  source: LedgerMatchCandidate,
  targets: LedgerMatchCandidate[]
): { matchedId: string | null; confidence: number; reason: string; autoSafe: boolean } {
  const srcAmt = Math.abs(Number(source.amount) || 0);
  const srcRef = (source.refNo || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^0+/, "");
  const srcMs = new Date(`${(source.date || "").slice(0, 10)}T00:00:00Z`).getTime();
  const srcParty = (source.partyName || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

  let best: { id: string; score: number; reason: string } | null = null;
  for (const t of targets) {
    const tAmt = Math.abs(Number(t.amount) || 0);
    if (Math.abs(srcAmt - tAmt) > 1.5) continue;
    let score = 50;
    const reasons = ["Amount matched"];
    const tRef = (t.refNo || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^0+/, "");
    if (srcRef && tRef && srcRef === tRef) {
      score += 35;
      reasons.push("Ref/Inv# exact");
    }
    const tMs = new Date(`${(t.date || "").slice(0, 10)}T00:00:00Z`).getTime();
    if (!Number.isNaN(srcMs) && !Number.isNaN(tMs)) {
      const days = Math.abs(srcMs - tMs) / 86400000;
      if (days <= 1) {
        score += 10;
        reasons.push("Date ±1d");
      } else if (days <= 7) {
        score += 5;
        reasons.push("Date ±7d");
      }
    }
    const tParty = (t.partyName || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (srcParty && tParty && (srcParty === tParty || srcParty.includes(tParty) || tParty.includes(srcParty))) {
      score += 5;
      reasons.push("Party name");
    }
    if (!best || score > best.score) best = { id: t.id, score: Math.min(99, score), reason: reasons.join(" + ") };
  }
  if (!best) return { matchedId: null, confidence: 0, reason: "No amount-matched ledger entry found", autoSafe: false };
  return { matchedId: best.id, confidence: best.score, reason: best.reason, autoSafe: best.score >= 85 };
}
