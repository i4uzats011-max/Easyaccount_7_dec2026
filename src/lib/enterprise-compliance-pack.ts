import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import {
  bankSuspenseEntries,
  billAllocations,
  chartOfAccounts,
  db,
  entities,
  journalLines,
  pool,
  tdsChallans,
  vouchers,
} from "@/db";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { parseEntityFeatures } from "@/lib/features";
import { evaluateStatutoryTaxAnd180DayExceptions } from "@/lib/tax-audit-exceptions";

export interface AutoBrsRuleSuggestion {
  suspenseId: string;
  txnDate: string;
  description: string;
  amount: number;
  direction: "DEPOSIT" | "WITHDRAWAL";
  matchedVoucherId: string | null;
  matchedVoucherNumber: string | null;
  suggestedTargetAccountId: string | null;
  suggestedTargetAccountName: string;
  confidencePct: number;
  ruleApplied: string;
}

export interface ApprovalQueueItem {
  voucherId: string;
  voucherNumber: string;
  voucherType: string;
  postingDate: string;
  partyName: string;
  totalAmount: number;
  status: string;
  triggerReason: string;
  severity: "CRITICAL" | "HIGH" | "MEDIUM";
}

export interface VendorComplianceAlertItem {
  id: string;
  alertType: "GST_180D_OVERDUE" | "GST_180D_WARNING" | "MSME_43BH_45D" | "GSTR2B_MISSING_GSTIN";
  partyName: string;
  voucherNumber: string;
  invoiceDate: string;
  daysElapsed: number;
  unpaidAmount: number;
  itcAtRisk: number;
  whatsappText: string;
  emailSubject: string;
  emailBody: string;
}

export interface Form3cdPackReport {
  generatedAt: string;
  financialYear: string;
  clauses: Array<{
    clauseNo: string;
    heading: string;
    statutorySection: string;
    flaggedCount: number;
    amountInvolved: number;
    status: "REVIEW_REQUIRED" | "CLEAN";
    details: string;
  }>;
  clause44GstBreakup: {
    totalInwardExpenditure: number;
    fromGstRegisteredEntities: number;
    fromCompositionOrUnregistered: number;
    fromImports: number;
  };
}

let auditTrailEnsured = false;
export async function ensureComplianceAuditTrailTable() {
  if (auditTrailEnsured) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS erp_audit_trail (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL,
      entity_id uuid,
      voucher_id uuid,
      action_type text NOT NULL,
      actor_email text NOT NULL,
      previous_state text NOT NULL DEFAULT '',
      new_state text NOT NULL DEFAULT '',
      remarks text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  auditTrailEnsured = true;
}

export async function recordComplianceAuditEvent(input: {
  tenantId: string;
  entityId?: string | null;
  voucherId?: string | null;
  actionType: string;
  actorEmail: string;
  previousState?: string;
  newState?: string;
  remarks?: string;
}) {
  await ensureComplianceAuditTrailTable();
  await pool.query(
    `INSERT INTO erp_audit_trail (tenant_id, entity_id, voucher_id, action_type, actor_email, previous_state, new_state, remarks)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      input.tenantId,
      input.entityId ?? null,
      input.voucherId ?? null,
      input.actionType,
      input.actorEmail,
      input.previousState ?? "",
      input.newState ?? "",
      input.remarks ?? "",
    ]
  );
}

const BRS_KEYWORD_RULES: Array<{ pattern: RegExp; glKeywords: RegExp; ruleName: string }> = [
  { pattern: /\b(bank charge|sms charge|folio|processing fee|dd charge)\b/i, glKeywords: /bank charge|finance cost/i, ruleName: "Auto-BRS Bank Charges Rule" },
  { pattern: /\b(interest|int\. cr|od int|sweep int)\b/i, glKeywords: /interest/i, ruleName: "Auto-BRS Bank Interest Rule" },
  { pattern: /\b(gst|cgst|igst|challan|pmt-06)\b/i, glKeywords: /gst|duties|tax|cash ledger/i, ruleName: "Auto-BRS GST Challan Rule" },
  { pattern: /\b(tds|281|oltas|income tax)\b/i, glKeywords: /tds|income tax/i, ruleName: "Auto-BRS TDS 281 Rule" },
  { pattern: /\b(freight|cha|shipping|customs|duty|icegate)\b/i, glKeywords: /freight|customs|cha|clearing/i, ruleName: "Auto-BRS Logistics/CHA Rule" },
];

export async function buildEnterpriseCompliancePack(tenantId: string, entityId?: string | null) {
  await ensureComplianceAuditTrailTable();
  const scopedEntityId = entityId && entityId !== "ALL" ? entityId : null;
  const [entityRows, allVouchers, suspenseRows, accounts, billRows, tdsRows, auditEventsRes] = await Promise.all([
    db.select().from(entities).where(eq(entities.tenant_id, tenantId)),
    db
      .select()
      .from(vouchers)
      .where(
        scopedEntityId
          ? and(eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, scopedEntityId))
          : eq(vouchers.tenant_id, tenantId)
      )
      .orderBy(desc(vouchers.posting_date)),
    db
      .select()
      .from(bankSuspenseEntries)
      .where(
        scopedEntityId
          ? and(eq(bankSuspenseEntries.tenant_id, tenantId), eq(bankSuspenseEntries.entity_id, scopedEntityId))
          : eq(bankSuspenseEntries.tenant_id, tenantId)
      )
      .orderBy(desc(bankSuspenseEntries.created_at))
      .limit(100),
    db
      .select()
      .from(chartOfAccounts)
      .where(
        scopedEntityId
          ? and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, scopedEntityId))
          : eq(chartOfAccounts.tenant_id, tenantId)
      ),
    db
      .select()
      .from(billAllocations)
      .where(
        scopedEntityId
          ? and(eq(billAllocations.tenant_id, tenantId), eq(billAllocations.entity_id, scopedEntityId))
          : eq(billAllocations.tenant_id, tenantId)
      )
      .catch(() => []),
    db
      .select()
      .from(tdsChallans)
      .where(
        scopedEntityId
          ? and(eq(tdsChallans.tenant_id, tenantId), eq(tdsChallans.entity_id, scopedEntityId))
          : eq(tdsChallans.tenant_id, tenantId)
      ),
    scopedEntityId
      ? pool.query(
          `SELECT id, voucher_id, action_type, actor_email, previous_state, new_state, remarks, created_at
           FROM erp_audit_trail WHERE tenant_id = $1 AND entity_id = $2 ORDER BY created_at DESC LIMIT 40`,
          [tenantId, scopedEntityId]
        )
      : pool.query(
          `SELECT id, voucher_id, action_type, actor_email, previous_state, new_state, remarks, created_at
           FROM erp_audit_trail WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 40`,
          [tenantId]
        ),
  ]);

  const postedVouchers = allVouchers.filter((v) => v.status === "POSTED");
  const entityMap = new Map(entityRows.map((e) => [e.id, e]));
  const statutory = evaluateStatutoryTaxAnd180DayExceptions({
    postedVouchers,
    allVouchers,
    entityMap,
    billRows,
  });

  // 1. Auto-BRS Rules Engine
  const autoBrsMatches: AutoBrsRuleSuggestion[] = suspenseRows
    .filter((s) => s.status === "SUSPENSE")
    .slice(0, 60)
    .map((s) => {
      const dr = Number(s.debit || 0);
      const cr = Number(s.credit || 0);
      const amt = Math.max(dr, cr);
      const direction: "DEPOSIT" | "WITHDRAWAL" = cr > dr ? "DEPOSIT" : "WITHDRAWAL";
      const descLow = s.description.toLowerCase();

      // Try matching open/posted voucher by exact/near amount + party token + date window <= 10d
      const sMs = Date.parse(s.txn_date) || Date.now();
      const matchedVch = postedVouchers.find((v) => {
        const vAmt = Number(v.total_amount || 0);
        if (Math.abs(vAmt - amt) > 1.0) return false;
        const vMs = Date.parse(v.posting_date) || sMs;
        if (Math.abs(vMs - sMs) > 10 * 86400000) return false;
        const pToken = (v.party_name || "").trim().toLowerCase().split(/\s+/)[0];
        return Boolean(pToken && pToken.length >= 3 && descLow.includes(pToken)) || descLow.includes(v.voucher_number.toLowerCase());
      });

      let targetAcc = matchedVch
        ? accounts.find((a) => a.name.toLowerCase() === (matchedVch.party_name || "").toLowerCase())
        : undefined;
      let ruleApplied = matchedVch ? "Exact Voucher Amount + Party Ref Match" : "";
      let confidence = matchedVch ? 95 : 55;

      if (!targetAcc) {
        for (const r of BRS_KEYWORD_RULES) {
          if (r.pattern.test(s.description)) {
            targetAcc = accounts.find((a) => r.glKeywords.test(`${a.name} ${a.sub_group}`));
            if (targetAcc) {
              ruleApplied = r.ruleName;
              confidence = 88;
              break;
            }
          }
        }
      }

      if (!targetAcc) {
        targetAcc = accounts.find((a) =>
          direction === "DEPOSIT"
            ? /debtor|sales|income/i.test(`${a.sub_group} ${a.name}`)
            : /creditor|expense|operating/i.test(`${a.sub_group} ${a.name}`)
        );
        if (!ruleApplied) ruleApplied = "Default Fallback Ledger Suggestion";
      }

      return {
        suspenseId: s.id,
        txnDate: s.txn_date,
        description: s.description,
        amount: amt,
        direction,
        matchedVoucherId: matchedVch?.id ?? null,
        matchedVoucherNumber: matchedVch?.voucher_number ?? null,
        suggestedTargetAccountId: targetAcc?.id ?? null,
        suggestedTargetAccountName: targetAcc?.name ?? "Unmapped Suspense",
        confidencePct: confidence,
        ruleApplied,
      };
    });

  // 2. Maker-Checker Approval Queue (Drafts + High-Value JVs + Critical Tax Risks)
  const criticalVchSet = new Set([
    ...statutory.incomeTaxExceptions.filter((x) => x.severity === "CRITICAL").map((x) => x.voucherNumber),
    ...statutory.gst180DayPaymentExceptions.filter((x) => x.severity === "CRITICAL").map((x) => x.voucherNumber),
  ]);
  const approvalQueue: ApprovalQueueItem[] = [];
  for (const v of allVouchers) {
    if (approvalQueue.length >= 100) break;
    if (v.status === "CANCELLED" || v.status === "REVERSED" || v.status === "OPTIONAL") continue;
    const amt = Number(v.total_amount || 0);
    const isDraft = v.status === "DRAFT";
    const isHighManualJv = v.voucher_type === "JOURNAL" && amt >= 500000 && !v.altered_by;
    const hasCriticalFlag = criticalVchSet.has(v.voucher_number) && !v.altered_by;
    if (!isDraft && !isHighManualJv && !hasCriticalFlag) continue;
    approvalQueue.push({
      voucherId: v.id,
      voucherNumber: v.voucher_number,
      voucherType: v.voucher_type,
      postingDate: v.posting_date,
      partyName: v.party_name || "Counterparty",
      totalAmount: amt,
      status: v.status,
      triggerReason: isDraft
        ? "Pending DRAFT -> Checker Sign-Off to Post"
        : hasCriticalFlag
          ? "Critical Income Tax / 180d Compliance Review Required"
          : "High-Value Manual Journal (>= ₹5L) Checker Scrutiny",
      severity: hasCriticalFlag ? "CRITICAL" : isDraft ? "HIGH" : "MEDIUM",
    });
  }

  // 3. 180-Day Sec 16(2) & GSTR-2B Vendor Alert Center
  const vendorAlerts: VendorComplianceAlertItem[] = [];
  for (const item of statutory.gst180DayPaymentExceptions.slice(0, 60)) {
    const isOver = (item.daysElapsed ?? 0) > 180;
    vendorAlerts.push({
      id: `alert-${item.id}`,
      alertType: isOver ? "GST_180D_OVERDUE" : "GST_180D_WARNING",
      partyName: item.partyName,
      voucherNumber: item.voucherNumber,
      invoiceDate: item.postingDate,
      daysElapsed: item.daysElapsed ?? 0,
      unpaidAmount: item.amount,
      itcAtRisk: item.taxOrRiskAmount,
      whatsappText: `GST Sec 16(2) Notice — Dear ${item.partyName}, Invoice ${item.voucherNumber} (dated ${item.postingDate}) has an unpaid balance of ₹${item.amount.toLocaleString("en-IN")} pending for ${item.daysElapsed} days (Rule 37 ITC risk: ₹${item.taxOrRiskAmount.toLocaleString("en-IN")}). Kindly confirm payment reconciliation status.`,
      emailSubject: `[Action Required] 180-Day GST Rule 37 Reconciliation — Inv ${item.voucherNumber}`,
      emailBody: `Dear ${item.partyName},\n\nInvoice ${item.voucherNumber} dated ${item.postingDate} shows unpaid balance ₹${item.amount.toLocaleString("en-IN")} aged ${item.daysElapsed} days (Rule 37 ITC impact ₹${item.taxOrRiskAmount.toLocaleString("en-IN")}). Kindly confirm settlement / credit note status.\n\nRegards,\nAccounts Compliance Team`,
    });
  }
  for (const gstFlag of statutory.gstComplianceExceptions.filter((g) => g.section.includes("Rule 36(4)")).slice(0, 25)) {
    vendorAlerts.push({
      id: `alert-${gstFlag.id}`,
      alertType: "GSTR2B_MISSING_GSTIN",
      partyName: gstFlag.partyName,
      voucherNumber: gstFlag.voucherNumber,
      invoiceDate: gstFlag.postingDate,
      daysElapsed: 0,
      unpaidAmount: gstFlag.amount,
      itcAtRisk: gstFlag.taxOrRiskAmount,
      whatsappText: `Dear ${gstFlag.partyName}, please share your valid 15-digit GSTIN and GSTR-1 filing status for Invoice ${gstFlag.voucherNumber} so that GSTR-2B ITC (₹${gstFlag.taxOrRiskAmount.toLocaleString("en-IN")}) can be reconciled promptly.`,
      emailSubject: `Missing GSTIN / GSTR-2B Sync Request — ${gstFlag.voucherNumber}`,
      emailBody: `Dear ${gstFlag.partyName},\n\nPlease share your 15-digit GSTIN and GSTR-1 filing details for ${gstFlag.voucherNumber} (Taxable/Total ₹${gstFlag.amount.toLocaleString("en-IN")}, GST ₹${gstFlag.taxOrRiskAmount.toLocaleString("en-IN")}).`,
    });
  }

  // 4. Form 3CD Tax Audit Pack + Clause 44 Breakup
  const clause40a3 = statutory.incomeTaxExceptions.filter((x) => x.section.includes("40A(3)"));
  const clause43bh = statutory.incomeTaxExceptions.filter((x) => x.section.includes("43B(h)"));
  const clauseTds = statutory.incomeTaxExceptions.filter((x) =>
    /^(Sec 194|Sec 393|ITA 2025 Sec 393)/i.test(x.section)
  );
  const clause269st = statutory.incomeTaxExceptions.filter((x) => x.section.includes("269ST"));

  const inwardVouchers = postedVouchers.filter((v) => v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE");
  const fromGstRegistered = inwardVouchers
    .filter((v) => !v.is_import && Boolean(v.party_gstin && v.party_gstin.trim().length === 15))
    .reduce((s, v) => s + Number(v.taxable_amount || v.total_amount || 0), 0);
  const fromImports = inwardVouchers
    .filter((v) => v.is_import)
    .reduce((s, v) => s + Number(v.taxable_amount || v.total_amount || 0), 0);
  const fromUnreg = inwardVouchers
    .filter((v) => !v.is_import && (!v.party_gstin || v.party_gstin.trim().length !== 15))
    .reduce((s, v) => s + Number(v.taxable_amount || v.total_amount || 0), 0);

  const fyNow = new Date(Date.now() + 330 * 60_000);
  const fyStartYr = fyNow.getUTCMonth() >= 3 ? fyNow.getUTCFullYear() : fyNow.getUTCFullYear() - 1;
  const form3cdPack: Form3cdPackReport = {
    generatedAt: new Date().toISOString(),
    financialYear: `FY ${fyStartYr}-${String(fyStartYr + 1).slice(-2)}`,
    clauses: [
      {
        clauseNo: "Clause 21(d)",
        heading: "Cash Payments Disallowed u/s 40A(3) / 40A(3A)",
        statutorySection: "Sec 40A(3) (>₹10,000/day)",
        flaggedCount: clause40a3.length,
        amountInvolved: Number(clause40a3.reduce((s, x) => s + x.amount, 0).toFixed(2)),
        status: clause40a3.length > 0 ? "REVIEW_REQUIRED" : "CLEAN",
        details: clause40a3.length > 0 ? `${clause40a3.length} cash expenditure entries above ₹10,000 need verification.` : "No Sec 40A(3) cash disallowance found.",
      },
      {
        clauseNo: "Clause 22 / Sec 43B(h)",
        heading: "Amounts Inadmissible u/s 23 of MSMED Act / Sec 43B(h)",
        statutorySection: "Sec 43B(h) (>45 Days MSME)",
        flaggedCount: clause43bh.length,
        amountInvolved: Number(clause43bh.reduce((s, x) => s + x.amount, 0).toFixed(2)),
        status: clause43bh.length > 0 ? "REVIEW_REQUIRED" : "CLEAN",
        details: clause43bh.length > 0 ? `${clause43bh.length} overdue vendor bills >45d must be checked for Udyam registration.` : "No >45d unpaid purchase bill warning.",
      },
      {
        clauseNo: "Clause 31 / Sec 269ST",
        heading: "Cash Receipts >= ₹2,00,000 Penalty Check",
        statutorySection: "Sec 269ST / 271DA",
        flaggedCount: clause269st.length,
        amountInvolved: Number(clause269st.reduce((s, x) => s + x.amount, 0).toFixed(2)),
        status: clause269st.length > 0 ? "REVIEW_REQUIRED" : "CLEAN",
        details: clause269st.length > 0 ? `${clause269st.length} large cash receipt/sale entries detected.` : "Clean: no cash receipt/sale >= ₹2L.",
      },
      {
        clauseNo: "Clause 34(a)",
        heading: "Tax Deducted at Source (TDS) Compliance & Challan 281",
        statutorySection: "Sec 194C / 194J / 194I / 194H / 194Q / 194T (ITA 2025 Sec 393)",
        flaggedCount: clauseTds.length,
        amountInvolved: Number(clauseTds.reduce((s, x) => s + x.taxOrRiskAmount, 0).toFixed(2)),
        status: clauseTds.length > 0 ? "REVIEW_REQUIRED" : "CLEAN",
        details: `${tdsRows.length} TDS challan(s) recorded | ${clauseTds.length} potential missed-TDS vouchers flagged.`,
      },
      {
        clauseNo: "GST Rule 37 / Sec 16(2)",
        heading: "180-Day Unpaid Purchase ITC Reversal Disclosure",
        statutorySection: "CGST Act Sec 16(2) 2nd Proviso",
        flaggedCount: statutory.exceptionSummary.gst180DayBreachedCount,
        amountInvolved: statutory.exceptionSummary.itcReversalRisk180DaysInr,
        status: statutory.exceptionSummary.gst180DayBreachedCount > 0 ? "REVIEW_REQUIRED" : "CLEAN",
        details: `${statutory.exceptionSummary.gst180DayBreachedCount} bills >180d overdue; ${statutory.exceptionSummary.gst180DayApproachingCount} bills between 151-180d.`,
      },
    ],
    clause44GstBreakup: {
      totalInwardExpenditure: Number((fromGstRegistered + fromUnreg + fromImports).toFixed(2)),
      fromGstRegisteredEntities: Number(fromGstRegistered.toFixed(2)),
      fromCompositionOrUnregistered: Number(fromUnreg.toFixed(2)),
      fromImports: Number(fromImports.toFixed(2)),
    },
  };

  return {
    autoBrsMatches,
    approvalQueue,
    vendorAlerts,
    form3cdPack,
    recentAuditEvents: auditEventsRes.rows,
  };
}

export async function decideVoucherApproval(input: {
  tenantId: string;
  voucherId: string;
  decision: "APPROVE_POST" | "REJECT_CANCEL";
  actorUserId?: string;
  actorEmail: string;
  remarks?: string;
}) {
  await ensureComplianceAuditTrailTable();
  const [existing] = await db
    .select()
    .from(vouchers)
    .where(and(eq(vouchers.id, input.voucherId), eq(vouchers.tenant_id, input.tenantId)))
    .limit(1);
  if (!existing) return null;

  // Enforce SAP OB52 Period Lock before Maker-Checker sign-off
  const [ent] = await db
    .select({ feature_flags: entities.feature_flags, is_gst_registered: entities.is_gst_registered })
    .from(entities)
    .where(and(eq(entities.id, existing.entity_id), eq(entities.tenant_id, input.tenantId)))
    .limit(1);
  if (ent) {
    const flags = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
    if (
      flags.booksLockedUntil &&
      /^\d{4}-\d{2}-\d{2}$/.test(flags.booksLockedUntil) &&
      existing.posting_date <= flags.booksLockedUntil
    ) {
      throw Object.assign(
        new Error(
          `SAP OB52 Period Lock: Books are frozen up to ${flags.booksLockedUntil}. Cannot approve/reject voucher ${existing.voucher_number} dated ${existing.posting_date}.`
        ),
        { statusCode: 403 }
      );
    }
  }

  // Enforce strict double-entry Dr === Cr before flipping status to POSTED
  if (input.decision === "APPROVE_POST") {
    const lines = await db
      .select({ debit: journalLines.debit, credit: journalLines.credit })
      .from(journalLines)
      .where(and(eq(journalLines.voucher_id, existing.id), eq(journalLines.tenant_id, input.tenantId)));
    const totalDr = Number(lines.reduce((s, l) => s + Number(l.debit || 0), 0).toFixed(2));
    const totalCr = Number(lines.reduce((s, l) => s + Number(l.credit || 0), 0).toFixed(2));
    if (lines.length === 0 || Math.abs(totalDr - totalCr) > 0.01) {
      throw Object.assign(
        new Error(
          `Cannot POST voucher ${existing.voucher_number}: Double-entry imbalanced (Dr ₹${totalDr.toFixed(2)} ≠ Cr ₹${totalCr.toFixed(2)}).`
        ),
        { statusCode: 400 }
      );
    }
  }

  if (input.decision === "APPROVE_POST" && (existing.status === "CANCELLED" || existing.status === "REVERSED")) {
    throw Object.assign(
      new Error(`Cannot approve ${existing.voucher_number}: voucher is already ${existing.status}.`),
      { statusCode: 409 }
    );
  }
  const targetStatus = input.decision === "APPROVE_POST" ? "POSTED" : "CANCELLED";
  const nowIso = new Date().toISOString();

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(vouchers)
      .set({
        status: targetStatus,
        altered_by: input.actorEmail,
        altered_on: nowIso,
      })
      .where(
        and(
          eq(vouchers.id, input.voucherId),
          eq(vouchers.tenant_id, input.tenantId),
          eq(vouchers.status, existing.status)
        )
      )
      .returning();
    return row;
  });
  if (!updated) {
    throw Object.assign(
      new Error(`Voucher ${existing.voucher_number} was modified concurrently. Refresh and retry.`),
      { statusCode: 409 }
    );
  }

  if (updated) {
    await recordComplianceAuditEvent({
      tenantId: input.tenantId,
      entityId: existing.entity_id,
      voucherId: existing.id,
      actionType: `MAKER_CHECKER_${input.decision}`,
      actorEmail: input.actorEmail,
      previousState: existing.status,
      newState: targetStatus,
      remarks: input.remarks || `${existing.voucher_number} signed off by ${input.actorEmail}`,
    });
    await appendTamperEvidentAuditLog({
      tenantId: input.tenantId,
      actorUserId: input.actorUserId || input.actorEmail,
      actorEmail: input.actorEmail,
      action: `MAKER_CHECKER_${input.decision}`,
      resourceType: "voucher",
      resourceId: existing.id,
      summary: `${existing.voucher_number}: ${existing.status} -> ${targetStatus} (${input.remarks || "Maker-Checker sign-off"})`,
      before: { status: existing.status },
      after: { status: targetStatus },
    });
  }

  return updated;
}

export async function bulkApproveHighConfidenceBrs(tenantId: string, suspenseIds: string[]) {
  if (suspenseIds.length === 0) return { reconciledCount: 0 };
  const rows = await db
    .select()
    .from(bankSuspenseEntries)
    .where(and(eq(bankSuspenseEntries.tenant_id, tenantId), inArray(bankSuspenseEntries.id, suspenseIds)));
  return { eligibleCount: rows.filter((r) => r.status === "SUSPENSE").length };
}
