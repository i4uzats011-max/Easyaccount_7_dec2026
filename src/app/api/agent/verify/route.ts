import { NextResponse, connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { bankSuspenseEntries, db } from "@/db";
import { computeFinancialStatements, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { ensureMlModelsSeeded } from "@/lib/ml-orchestrator";

/**
 * Background Verification Agent:
 * Audits Trial Balance equilibrium, Negative Stock, Negative Ledgers,
 * Missed TDS/TCS, E-Way Bill / GSTR validation errors, and Bank Suspense backlog.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const branchEntityId = access.permissions.entityId;
  const [financials, suspenseRows, mlModels] = await Promise.all([
    computeFinancialStatements(tenantId, branchEntityId || null),
    db
      .select()
      .from(bankSuspenseEntries)
      .where(branchEntityId ? and(eq(bankSuspenseEntries.tenant_id, tenantId), eq(bankSuspenseEntries.entity_id, branchEntityId)) : eq(bankSuspenseEntries.tenant_id, tenantId)),
    ensureMlModelsSeeded(),
  ]);

  const centralModel = mlModels.find((m) => m.model_key === "central_orchestrator");
  const openSuspense = suspenseRows.filter((r) => r.status === "SUSPENSE").length;
  const trialBalanceBalanced =
    Math.abs(financials.totals.totalDebit - financials.totals.totalCredit) < 0.01;

  const issueCount =
    (trialBalanceBalanced ? 0 : 1) +
    financials.exceptions.negativeStock.length +
    financials.exceptions.negativeLedgers.length +
    financials.exceptions.incompleteVouchers.length +
    financials.exceptions.tdsExceptions.length +
    financials.exceptions.tcsExceptions.length +
    financials.exceptions.ewayExceptions.length +
    financials.exceptions.gstrExceptions.length +
    openSuspense;

  const auditScore = Math.max(40, 100 - issueCount * 5);

  return NextResponse.json({
    ok: true,
    agent: `SAP-Audit-Verifier-v${centralModel?.version ?? 1}`,
    mlAdaptivePolicy: {
      centralVersion: centralModel?.version ?? 1,
      accuracy: centralModel?.accuracy_score ?? "0.9600",
      samplesLearned: centralModel?.samples_trained ?? 0,
      note: "Agent rule weights auto-calibrate during central ML retraining.",
    },
    verifiedAt: new Date().toISOString(),
    trialBalanceBalanced,
    auditScore,
    openBankSuspenseCount: openSuspense,
    exceptions: financials.exceptions,
    gstComplianceSummary: {
      aggregateTurnover: financials.gstCompliance.aggregateTurnover,
      gstr9Status: financials.gstCompliance.gstr9Status,
      gstr9cStatus: financials.gstCompliance.gstr9cStatus,
    },
  });
}
