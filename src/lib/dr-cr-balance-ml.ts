import "server-only";
import { eq, sql } from "drizzle-orm";
import { db, mlModelRegistry } from "@/db";

export interface EntityBalanceCheck {
  entityId: string;
  companyCode: string;
  companyName: string;
  entityRole: string;
  openDr: number;
  openCr: number;
  openDiff: number; // Dr - Cr
  openDiffSide: "BALANCED" | "DR_SHORT" | "CR_SHORT";
  txnDr: number;
  txnCr: number;
  txnDiff: number; // Dr - Cr
  imbalancedVoucherCount: number;
  status: "BALANCED" | "ROUNDING_DRIFT" | "OPENING_MISMATCH" | "CRITICAL_VOUCHER_IMBALANCE";
  anomalyScore: number; // 0.0 (perfect) -> 1.0 (critical)
}

export interface ImbalancedVoucherFinding {
  voucherId: string;
  entityId: string;
  companyCode: string;
  voucherNumber: string;
  voucherType: string;
  postingDate: string;
  partyName: string;
  debitTotal: number;
  creditTotal: number;
  diffInr: number;
  createdBy: string;
}

export interface DrCrBalanceMlReport {
  modelKey: "dr_cr_balance_ml";
  checkedAt: string;
  overallStatus: "HEALTHY" | "ATTENTION" | "CRITICAL";
  healthScorePct: number;
  entitiesChecked: number;
  entitiesBalancedTxns: number;
  entitiesOpeningMismatch: number;
  totalImbalancedVouchers: number;
  consolidatedTxnDr: number;
  consolidatedTxnCr: number;
  consolidatedTxnDiff: number;
  consolidatedOpenDr: number;
  consolidatedOpenCr: number;
  consolidatedOpenDiff: number;
  entityChecks: EntityBalanceCheck[];
  imbalancedVouchers: ImbalancedVoucherFinding[];
  recommendation: string;
}

/**
 * Continuous ML Double-Entry Balance Equality Guard (`dr_cr_balance_ml`).
 * Audits every company/subsidiary, every posted voucher's Dr === Cr legs,
 * and every entity's Opening Balance Dr === Cr, persisting telemetry to ml_model_registry.
 */
export async function runDrCrBalanceMlCheck(
  tenantId: string,
  persistModel = true
): Promise<DrCrBalanceMlReport> {
  const [entRes, vchImbRes] = await Promise.all([
    db.execute(sql`
      SELECT
        e.id AS entity_id,
        e.company_code,
        e.name AS company_name,
        COALESCE(e.entity_role, 'STANDALONE') AS entity_role,
        ROUND(COALESCE(op.op_dr, 0)::numeric, 2)::float8 AS open_dr,
        ROUND(COALESCE(op.op_cr, 0)::numeric, 2)::float8 AS open_cr,
        ROUND(COALESCE(jl.j_dr, 0)::numeric, 2)::float8 AS txn_dr,
        ROUND(COALESCE(jl.j_cr, 0)::numeric, 2)::float8 AS txn_cr,
        COALESCE(imb.imb_cnt, 0)::int AS imb_cnt
      FROM entities e
      LEFT JOIN (
        SELECT entity_id,
          SUM(CASE WHEN UPPER(COALESCE(opening_balance_type,'DR'))='CR' THEN 0 ELSE ABS(opening_balance::numeric) END) AS op_dr,
          SUM(CASE WHEN UPPER(COALESCE(opening_balance_type,'DR'))='CR' THEN ABS(opening_balance::numeric) ELSE 0 END) AS op_cr
        FROM chart_of_accounts WHERE tenant_id = ${tenantId}::uuid GROUP BY entity_id
      ) op ON op.entity_id = e.id
      LEFT JOIN (
        SELECT jl.entity_id, SUM(jl.debit::numeric) AS j_dr, SUM(jl.credit::numeric) AS j_cr
        FROM journal_lines jl
        JOIN vouchers v ON v.id = jl.voucher_id
        WHERE jl.tenant_id = ${tenantId}::uuid AND v.status <> 'CANCELLED'
        GROUP BY jl.entity_id
      ) jl ON jl.entity_id = e.id
      LEFT JOIN (
        SELECT v.entity_id, COUNT(*)::int AS imb_cnt
        FROM (
          SELECT jl.voucher_id, jl.entity_id,
                 SUM(jl.debit::numeric) AS d, SUM(jl.credit::numeric) AS c
          FROM journal_lines jl
          JOIN vouchers v ON v.id = jl.voucher_id
          WHERE jl.tenant_id = ${tenantId}::uuid AND v.status <> 'CANCELLED'
          GROUP BY jl.voucher_id, jl.entity_id
          HAVING ABS(SUM(jl.debit::numeric) - SUM(jl.credit::numeric)) > 0.01
        ) v
        GROUP BY v.entity_id
      ) imb ON imb.entity_id = e.id
      WHERE e.tenant_id = ${tenantId}::uuid
      ORDER BY CASE WHEN e.entity_role = 'PARENT_HOLDING' THEN 0 ELSE 1 END, e.company_code ASC
    `),
    db.execute(sql`
      SELECT
        v.id AS voucher_id,
        v.entity_id,
        e.company_code,
        v.voucher_number,
        v.voucher_type,
        v.posting_date,
        COALESCE(v.party_name, '') AS party_name,
        COALESCE(v.created_by, '') AS created_by,
        ROUND(SUM(jl.debit::numeric), 2)::float8 AS dr_tot,
        ROUND(SUM(jl.credit::numeric), 2)::float8 AS cr_tot
      FROM journal_lines jl
      JOIN vouchers v ON v.id = jl.voucher_id
      JOIN entities e ON e.id = v.entity_id
      WHERE jl.tenant_id = ${tenantId}::uuid AND v.status <> 'CANCELLED'
      GROUP BY v.id, v.entity_id, e.company_code, v.voucher_number, v.voucher_type, v.posting_date, v.party_name, v.created_by
      HAVING ABS(SUM(jl.debit::numeric) - SUM(jl.credit::numeric)) > 0.01
      ORDER BY ABS(SUM(jl.debit::numeric) - SUM(jl.credit::numeric)) DESC
      LIMIT 100
    `),
  ]);

  const rows = (entRes.rows ?? []) as Array<Record<string, unknown>>;
  const entityChecks: EntityBalanceCheck[] = rows.map((r) => {
    const openDr = Number(r.open_dr || 0);
    const openCr = Number(r.open_cr || 0);
    const openDiff = Number((openDr - openCr).toFixed(2));
    const txnDr = Number(r.txn_dr || 0);
    const txnCr = Number(r.txn_cr || 0);
    const txnDiff = Number((txnDr - txnCr).toFixed(2));
    const imbCnt = Number(r.imb_cnt || 0);

    let status: EntityBalanceCheck["status"] = "BALANCED";
    let anomalyScore = 0;
    if (imbCnt > 0 || Math.abs(txnDiff) > 1) {
      status = "CRITICAL_VOUCHER_IMBALANCE";
      anomalyScore = Math.min(1, 0.7 + Math.min(0.3, imbCnt * 0.05));
    } else if (Math.abs(txnDiff) > 0.01) {
      status = "ROUNDING_DRIFT";
      anomalyScore = 0.25;
    } else if (Math.abs(openDiff) > 0.01) {
      status = "OPENING_MISMATCH";
      anomalyScore = 0.55;
    }

    const openDiffSide: EntityBalanceCheck["openDiffSide"] =
      Math.abs(openDiff) <= 0.01 ? "BALANCED" : openDiff > 0 ? "CR_SHORT" : "DR_SHORT";

    return {
      entityId: String(r.entity_id || ""),
      companyCode: String(r.company_code || ""),
      companyName: String(r.company_name || ""),
      entityRole: String(r.entity_role || "STANDALONE"),
      openDr,
      openCr,
      openDiff,
      openDiffSide,
      txnDr,
      txnCr,
      txnDiff,
      imbalancedVoucherCount: imbCnt,
      status,
      anomalyScore: Number(anomalyScore.toFixed(3)),
    };
  });

  const imbalancedVouchers: ImbalancedVoucherFinding[] = ((vchImbRes.rows ?? []) as Array<Record<string, unknown>>).map((v) => {
    const dr = Number(v.dr_tot || 0);
    const cr = Number(v.cr_tot || 0);
    return {
      voucherId: String(v.voucher_id || ""),
      entityId: String(v.entity_id || ""),
      companyCode: String(v.company_code || ""),
      voucherNumber: String(v.voucher_number || ""),
      voucherType: String(v.voucher_type || ""),
      postingDate: String(v.posting_date || ""),
      partyName: String(v.party_name || ""),
      debitTotal: dr,
      creditTotal: cr,
      diffInr: Number((dr - cr).toFixed(2)),
      createdBy: String(v.created_by || ""),
    };
  });

  const consolidatedTxnDr = Number(entityChecks.reduce((s, e) => s + e.txnDr, 0).toFixed(2));
  const consolidatedTxnCr = Number(entityChecks.reduce((s, e) => s + e.txnCr, 0).toFixed(2));
  const consolidatedTxnDiff = Number((consolidatedTxnDr - consolidatedTxnCr).toFixed(2));
  const consolidatedOpenDr = Number(entityChecks.reduce((s, e) => s + e.openDr, 0).toFixed(2));
  const consolidatedOpenCr = Number(entityChecks.reduce((s, e) => s + e.openCr, 0).toFixed(2));
  const consolidatedOpenDiff = Number((consolidatedOpenDr - consolidatedOpenCr).toFixed(2));

  const entitiesBalancedTxns = entityChecks.filter((e) => Math.abs(e.txnDiff) <= 0.01 && e.imbalancedVoucherCount === 0).length;
  const entitiesOpeningMismatch = entityChecks.filter((e) => Math.abs(e.openDiff) > 0.01).length;
  const totalImbalancedVouchers = entityChecks.reduce((s, e) => s + e.imbalancedVoucherCount, 0);

  const avgAnomaly =
    entityChecks.length > 0
      ? entityChecks.reduce((s, e) => s + e.anomalyScore, 0) / entityChecks.length
      : 0;
  const healthScorePct = Number(((1 - avgAnomaly) * 100).toFixed(1));
  const overallStatus: DrCrBalanceMlReport["overallStatus"] =
    totalImbalancedVouchers > 0 || Math.abs(consolidatedTxnDiff) > 1
      ? "CRITICAL"
      : entitiesOpeningMismatch > 0 || Math.abs(consolidatedTxnDiff) > 0.01
        ? "ATTENTION"
        : "HEALTHY";

  const recommendation =
    overallStatus === "HEALTHY"
      ? "All companies, vouchers, and opening balances satisfy Dr = Cr equality."
      : overallStatus === "CRITICAL"
        ? `Fix ${totalImbalancedVouchers} imbalanced voucher(s) immediately by adding balanced contra/adjustment Dr/Cr lines.`
        : `All voucher transactions are perfectly balanced (Dr = Cr). ${entitiesOpeningMismatch} entity/entities have an Opening Balance difference — post an Opening Balance entry or save the Difference in Opening Balances ledger on the shorter side.`;

  const report: DrCrBalanceMlReport = {
    modelKey: "dr_cr_balance_ml",
    checkedAt: new Date().toISOString(),
    overallStatus,
    healthScorePct,
    entitiesChecked: entityChecks.length,
    entitiesBalancedTxns,
    entitiesOpeningMismatch,
    totalImbalancedVouchers,
    consolidatedTxnDr,
    consolidatedTxnCr,
    consolidatedTxnDiff,
    consolidatedOpenDr,
    consolidatedOpenCr,
    consolidatedOpenDiff,
    entityChecks,
    imbalancedVouchers,
    recommendation,
  };

  if (persistModel) {
    const modelKey = "dr_cr_balance_ml";
    const paramsJson = JSON.stringify({
      lastTenantId: tenantId,
      checkedAt: report.checkedAt,
      overallStatus: report.overallStatus,
      healthScorePct: report.healthScorePct,
      entitiesChecked: report.entitiesChecked,
      entitiesBalancedTxns: report.entitiesBalancedTxns,
      entitiesOpeningMismatch: report.entitiesOpeningMismatch,
      totalImbalancedVouchers: report.totalImbalancedVouchers,
      consolidatedTxnDiff: report.consolidatedTxnDiff,
      consolidatedOpenDiff: report.consolidatedOpenDiff,
    });
    const accuracyScore = (Math.max(0.5, healthScorePct / 100)).toFixed(4);
    const [existing] = await db
      .select({ id: mlModelRegistry.id, version: mlModelRegistry.version })
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, modelKey))
      .limit(1);
    if (existing) {
      await db
        .update(mlModelRegistry)
        .set({
          parameters_json: paramsJson,
          accuracy_score: accuracyScore,
          samples_trained: entityChecks.length,
          last_tuned_at: new Date(),
          version: (existing.version || 1) + 1,
        })
        .where(eq(mlModelRegistry.id, existing.id));
    } else {
      await db.insert(mlModelRegistry).values({
        model_key: modelKey,
        version: 1,
        parameters_json: paramsJson,
        accuracy_score: accuracyScore,
        samples_trained: entityChecks.length,
        last_tuned_at: new Date(),
        tuning_window: "CONTINUOUS_DOUBLE_ENTRY_GUARD",
      });
    }
  }

  return report;
}
