import "server-only";
import { and, eq, ne, notLike, sql } from "drizzle-orm";
import {
  billAllocations,
  chartOfAccounts,
  db,
  entities,
  godowns,
  inventoryItems,
  mlModelRegistry,
  pool,
  unitMasters,
  vouchers,
} from "@/db";
import { askAccountingCopilotDetailed, listAiGatewayModels } from "@/lib/ai";
import { parseEntityFeatures, requiresMandatoryEditLog } from "@/lib/features";
import { evaluateStatutoryTaxAnd180DayExceptions } from "@/lib/tax-audit-exceptions";

export interface RegulationRuleCheck {
  code: string;
  title: string;
  regulationSource: string;
  status: "PASS" | "WARN" | "FAIL";
  score: number;
  summary: string;
  evidence: Record<string, string | number | boolean>;
}

export interface RegulationAuditReport {
  tenantId: string;
  auditedAt: string;
  overallScorePct: number;
  overallStatus: "COMPLIANT" | "NEEDS_ATTENTION" | "NON_COMPLIANT";
  passCount: number;
  warnCount: number;
  failCount: number;
  checks: RegulationRuleCheck[];
  aiAuditorVerdict?: {
    answer: string;
    modelUsed: string;
    providerUsed: string;
    latencyMs: number;
    failoverTrace: string[];
  };
}

/**
 * Independent Regulation & Engineering Compliance Auditor:
 * Verifies live PostgreSQL data, statutory Indian Tax/GST rules, and USER_INSTRUCTIONS_LOG invariants.
 */
export async function runRegulationComplianceAudit(
  tenantId: string,
  opts?: { includeAiVerdict?: boolean; modelId?: string }
): Promise<RegulationAuditReport> {
  const [
    entityRows,
    allVouchers,
    billRows,
    dbMetaRes,
    imbalancedRes,
    orphanJlRes,
    unitLockRes,
    unitMismatchRes,
    negStockRes,
    godownCountRes,
    unitCountRes,
    ledgerCountRes,
    mlRows,
    aiCatalog,
  ] = await Promise.all([
    db.select().from(entities).where(eq(entities.tenant_id, tenantId)),
    db.select().from(vouchers).where(eq(vouchers.tenant_id, tenantId)),
    db.select().from(billAllocations).where(eq(billAllocations.tenant_id, tenantId)).catch(() => []),
    db.execute(sql`SELECT current_database() AS db`),
    pool.query(
      `SELECT count(*)::int AS cnt FROM (
         SELECT v.id
         FROM vouchers v
         JOIN journal_lines jl ON jl.voucher_id = v.id
         WHERE v.tenant_id = $1 AND v.status = 'POSTED'
         GROUP BY v.id
         HAVING ABS(COALESCE(SUM(jl.debit), 0) - COALESCE(SUM(jl.credit), 0)) > 0.05
       ) t`,
      [tenantId]
    ),
    pool.query(
      `SELECT count(*)::int AS cnt
       FROM journal_lines jl
       LEFT JOIN chart_of_accounts a ON a.id = jl.account_id
       WHERE jl.tenant_id = $1 AND a.id IS NULL`,
      [tenantId]
    ),
    pool.query(
      `SELECT
         count(*)::int AS total_items,
         count(*) FILTER (WHERE is_unit_locked = true)::int AS locked_items,
         count(*) FILTER (
           WHERE is_unit_locked = false AND (
             EXISTS (SELECT 1 FROM voucher_inventory_lines vil WHERE vil.item_id = inventory_items.id)
             OR EXISTS (SELECT 1 FROM inventory_movements im WHERE im.item_id = inventory_items.id)
           )
         )::int AS unlocked_with_txns
       FROM inventory_items WHERE tenant_id = $1`,
      [tenantId]
    ),
    pool.query(
      `SELECT count(*)::int AS cnt
       FROM voucher_inventory_lines vil
       JOIN inventory_items ii ON ii.id = vil.item_id
       WHERE vil.tenant_id = $1
         AND ii.is_unit_locked = true
         AND vil.qty > 0
         AND UPPER(TRIM(vil.unit_code)) <> UPPER(TRIM(ii.unit))
         AND COALESCE(ii.extra_units, '[]') NOT ILIKE '%' || UPPER(TRIM(vil.unit_code)) || '%'`,
      [tenantId]
    ),
    db
      .select({ cnt: sql<number>`count(*)::int` })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.tenant_id, tenantId), sql`${inventoryItems.qty_on_hand} < 0`)),
    db.select({ cnt: sql<number>`count(*)::int` }).from(godowns).where(eq(godowns.tenant_id, tenantId)),
    db.select({ cnt: sql<number>`count(*)::int` }).from(unitMasters).where(eq(unitMasters.tenant_id, tenantId)),
    db.select({ cnt: sql<number>`count(*)::int` }).from(chartOfAccounts).where(eq(chartOfAccounts.tenant_id, tenantId)),
    db
      .select()
      .from(mlModelRegistry)
      .where(
        and(
          notLike(mlModelRegistry.model_key, "%:%"),
          notLike(mlModelRegistry.model_key, "%_notice_reply_ml"),
          ne(mlModelRegistry.model_key, "document_extraction_learner")
        )
      ),
    listAiGatewayModels().catch(() => ({
      ok: false,
      ollamaOk: false,
      models: [],
      enabledCount: 0,
      ollamaBaseUrl: "http://127.0.0.1:11434",
      defaultModel: "ca-rule-engine-v1",
      telemetry: { totalCalls: 0, ollamaSuccess: 0, gatewaySuccess: 0, ruleEngineFallbackSuccess: 0, failoversTriggered: 0, lastProviderUsed: "unknown", lastModelUsed: "unknown", lastLatencyMs: 0, recentCalls: [] },
    })),
  ]);

  const postedVouchers = allVouchers.filter((v) => v.status === "POSTED");
  const entityMap = new Map(entityRows.map((e) => [e.id, e]));
  const statutory = evaluateStatutoryTaxAnd180DayExceptions({
    postedVouchers,
    allVouchers,
    entityMap,
    billRows,
  });

  const activeDbName = String((dbMetaRes.rows[0] as { db?: string } | undefined)?.db ?? "unknown");
  const imbalancedCount = Number(imbalancedRes.rows[0]?.cnt ?? 0);
  const orphanLines = Number(orphanJlRes.rows[0]?.cnt ?? 0);
  const totalItems = Number(unitLockRes.rows[0]?.total_items ?? 0);
  const lockedItems = Number(unitLockRes.rows[0]?.locked_items ?? 0);
  const unlockedWithTxns = Number(unitLockRes.rows[0]?.unlocked_with_txns ?? 0);
  const unitMismatchCount = Number(unitMismatchRes.rows[0]?.cnt ?? 0);
  const negStockCount = Number(negStockRes[0]?.cnt ?? 0);
  const godownsCount = Number(godownCountRes[0]?.cnt ?? 0);
  const unitsCount = Number(unitCountRes[0]?.cnt ?? 0);
  const ledgersCount = Number(ledgerCountRes[0]?.cnt ?? 0);

  // Check REG-04 MCA Rule 11(g) Edit Log on Entities
  const corpEntities = entityRows.filter((e) => {
    const flags = parseEntityFeatures(e.feature_flags, e.is_gst_registered);
    return requiresMandatoryEditLog(flags.legalConstitution);
  });
  const corpEditLogViolations = corpEntities.filter(
    (e) => !parseEntityFeatures(e.feature_flags, e.is_gst_registered).editLog
  ).length;

  // Check REG-03 Sec 32 Non-GST tax collection violations
  const sec32Violations = statutory.gstComplianceExceptions.filter((x) => x.section.includes("Sec 32")).length;

  // Check REG-10 Trained ML / Pattern Model
  const patternModel = mlRows.find((m) => m.model_key === "accounting_pattern_learner");
  const orchestratorModel = mlRows.find((m) => m.model_key === "central_orchestrator");

  const checks: RegulationRuleCheck[] = [
    {
      code: "REG-01",
      title: "Strict Double-Entry Integrity (Dr === Cr)",
      regulationSource: "Directive 2.3 / Accounting Principle",
      status: imbalancedCount === 0 ? "PASS" : "FAIL",
      score: imbalancedCount === 0 ? 100 : 0,
      summary:
        imbalancedCount === 0
          ? `All ${postedVouchers.length.toLocaleString("en-IN")} POSTED vouchers balance exactly (0 imbalanced entries).`
          : `${imbalancedCount} POSTED voucher(s) have Debit != Credit variance > ₹0.05.`,
      evidence: { postedVouchers: postedVouchers.length, imbalancedCount },
    },
    {
      code: "REG-02",
      title: "Stock Item Unit-Lock After First Transaction",
      regulationSource: "Directive 2.1 / Inventory Integrity",
      status: unlockedWithTxns === 0 && unitMismatchCount === 0 ? "PASS" : "WARN",
      score: unlockedWithTxns === 0 && unitMismatchCount === 0 ? 100 : 70,
      summary:
        unlockedWithTxns === 0 && unitMismatchCount === 0
          ? `${lockedItems}/${totalItems} SKUs locked with 0 post-lock unit violations.`
          : `${unlockedWithTxns} SKUs with entries unlocked; ${unitMismatchCount} line unit mismatches found.`,
      evidence: { totalItems, lockedItems, unlockedWithTxns, unitMismatchCount },
    },
    {
      code: "REG-03",
      title: "Optional GST Registration & Sec 32 Tax Guard",
      regulationSource: "Directive 1.2 / 3.2 / CGST Sec 32",
      status: sec32Violations === 0 ? "PASS" : "FAIL",
      score: sec32Violations === 0 ? 100 : 25,
      summary:
        sec32Violations === 0
          ? `Non-GST entities cleanly supported across ${entityRows.length} company profiles with 0 Sec 32 violations.`
          : `${sec32Violations} non-GST voucher(s) collected GST improperly.`,
      evidence: { entitiesCount: entityRows.length, sec32Violations },
    },
    {
      code: "REG-04",
      title: "MCA Rule 11(g) Audit Trail for Companies & LLPs",
      regulationSource: "Directive 3.6 / Companies Act",
      status: corpEditLogViolations === 0 ? "PASS" : "FAIL",
      score: corpEditLogViolations === 0 ? 100 : 0,
      summary:
        corpEntities.length === 0
          ? "No Private/Public Ltd/OPC/LLP entity requires forced corporate edit-log lock; audit trail enabled."
          : `${corpEntities.length} corporate/LLP entity(s) have mandatory Edit Log enforced.`,
      evidence: { corporateEntities: corpEntities.length, corpEditLogViolations },
    },
    {
      code: "REG-05",
      title: "Pass-1 Masters -> Pass-2 Transactions Referential Order",
      regulationSource: "Directive 1.5 / XML Coordinator",
      status: orphanLines === 0 ? "PASS" : "FAIL",
      score: orphanLines === 0 ? 100 : 0,
      summary:
        orphanLines === 0
          ? `${ledgersCount} GL ledgers, ${unitsCount} units & ${totalItems} SKUs linked with 0 orphan journal lines.`
          : `${orphanLines} orphan journal lines found referencing missing ledgers.`,
      evidence: { ledgersCount, unitsCount, totalItems, orphanLines },
    },
    {
      code: "REG-06",
      title: "Godown Consolidation & Negative Stock Control",
      regulationSource: "Directive 3.10 / SA 501 Physical Stock",
      status: negStockCount === 0 && godownsCount <= 2 ? "PASS" : "WARN",
      score: negStockCount === 0 ? (godownsCount <= 2 ? 100 : 85) : 65,
      summary: `Godowns: ${godownsCount} | Negative stock SKUs: ${negStockCount}.`,
      evidence: { godownsCount, negStockCount },
    },
    {
      code: "REG-07",
      title: "Income Tax Act Controls (40A(3), 269ST, 43B(h), TDS)",
      regulationSource: "Income-tax Act, 2025 / 1961",
      status: statutory.exceptionSummary.incomeTaxRiskCount === 0 ? "PASS" : "WARN",
      score: statutory.exceptionSummary.incomeTaxRiskCount === 0 ? 100 : 75,
      summary: `${statutory.exceptionSummary.incomeTaxRiskCount} Income Tax / TDS flags surfaced (Exposure ₹${statutory.exceptionSummary.incomeTaxExposureInr.toLocaleString("en-IN")}) for CA triage.`,
      evidence: {
        incomeTaxFlags: statutory.exceptionSummary.incomeTaxRiskCount,
        tdsShortfalls: statutory.exceptionSummary.tdsShortfallCount,
        exposureInr: statutory.exceptionSummary.incomeTaxExposureInr,
      },
    },
    {
      code: "REG-08",
      title: "CGST Sec 16(2) 180-Day Payment & GST Compliance Tracker",
      regulationSource: "CGST Sec 16(2) Rule 37 / Rule 36(4) / Rule 138",
      status: statutory.exceptionSummary.gst180DayBreachedCount === 0 ? "PASS" : "WARN",
      score: statutory.exceptionSummary.gst180DayBreachedCount === 0 ? 100 : 70,
      summary: `${statutory.exceptionSummary.gst180DayBreachedCount} bills >180d unpaid (ITC Risk ₹${statutory.exceptionSummary.itcReversalRisk180DaysInr.toLocaleString("en-IN")}), ${statutory.exceptionSummary.gst180DayApproachingCount} approaching (151-180d).`,
      evidence: {
        breached180d: statutory.exceptionSummary.gst180DayBreachedCount,
        approaching180d: statutory.exceptionSummary.gst180DayApproachingCount,
        itcRisk180d: statutory.exceptionSummary.itcReversalRisk180DaysInr,
        gstFlags: statutory.exceptionSummary.gstComplianceRiskCount,
      },
    },
    {
      code: "REG-09",
      title: "VPS Low-Latency DB, Ollama Sharing & Zero-Failure AI",
      regulationSource: "Directive 3.10 & 3.12",
      status: aiCatalog.enabledCount > 0 ? "PASS" : "WARN",
      score: aiCatalog.ollamaOk ? 100 : 85,
      summary: `Active DB: ${activeDbName} | Shared Ollama: ${aiCatalog.ollamaOk ? "Live" : "Offline/Failover"} (${aiCatalog.enabledCount} routes).`,
      evidence: { activeDbName, ollamaOk: aiCatalog.ollamaOk, enabledAiModels: aiCatalog.enabledCount },
    },
    {
      code: "REG-10",
      title: "Dedicated Accounting Pattern Learner Model",
      regulationSource: "Pattern Calibration Registry",
      status: (patternModel?.samples_trained ?? 0) > 0 ? "PASS" : "WARN",
      score: (patternModel?.samples_trained ?? 0) > 0 ? 100 : 60,
      summary: patternModel
        ? `Pattern Learner v${patternModel.version} trained on ${patternModel.samples_trained} real vouchers (Accuracy ${patternModel.accuracy_score}).`
        : "Pattern Learner awaiting first retrain run.",
      evidence: {
        patternSamples: patternModel?.samples_trained ?? 0,
        patternAccuracy: patternModel?.accuracy_score ?? "0",
        orchestratorAccuracy: orchestratorModel?.accuracy_score ?? "0",
      },
    },
  ];

  const passCount = checks.filter((c) => c.status === "PASS").length;
  const warnCount = checks.filter((c) => c.status === "WARN").length;
  const failCount = checks.filter((c) => c.status === "FAIL").length;
  const overallScorePct = Math.round(checks.reduce((s, c) => s + c.score, 0) / checks.length);
  const overallStatus = failCount > 0 ? "NON_COMPLIANT" : warnCount > 0 ? "NEEDS_ATTENTION" : "COMPLIANT";

  let aiAuditorVerdict: RegulationAuditReport["aiAuditorVerdict"];
  if (opts?.includeAiVerdict) {
    const scorecardText = checks
      .map((c) => `${c.code} [${c.status}] ${c.title}: ${c.summary}`)
      .join("\n");
    const aiRes = await askAccountingCopilotDetailed(
      "Review these 10 live Regulation & Compliance audit checks as an independent Internal Auditor. Highlight critical passes, explain any WARN/FAIL items cleanly, and give top 3 priority remediation steps.",
      opts.modelId || "myaccount-reg-auditor",
      scorecardText
    );
    aiAuditorVerdict = {
      answer: aiRes.answer,
      modelUsed: aiRes.modelUsed,
      providerUsed: aiRes.providerUsed,
      latencyMs: aiRes.latencyMs,
      failoverTrace: aiRes.failoverTrace,
    };
  }

  return {
    tenantId,
    auditedAt: new Date().toISOString(),
    overallScorePct,
    overallStatus,
    passCount,
    warnCount,
    failCount,
    checks,
    aiAuditorVerdict,
  };
}
