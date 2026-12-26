import { runGstComplianceMonitor, type GstMonitorVoucherLike } from "./gst-compliance-monitor";
import { scanTaxAuditRedFlags, type AuditRedFlagVoucherLike } from "./tax-audit-redflags";

export interface UnifiedErpAlert {
  id: string;
  domain: "GST" | "INCOME_TAX_3CD" | "AUDIT" | "WORKING_CAPITAL";
  severity: "CRITICAL" | "HIGH" | "MEDIUM";
  title: string;
  actionHint: string;
  exposureInr: number;
}

export function buildUnifiedErpAlerts(input: {
  vouchers: Array<GstMonitorVoucherLike & AuditRedFlagVoucherLike>;
  unpaidOver180Count?: number;
  unpaidOver180ItcRisk?: number;
  pendingRuleProposals?: number;
}): {
  criticalCount: number;
  highCount: number;
  totalCount: number;
  alerts: UnifiedErpAlert[];
} {
  const alerts: UnifiedErpAlert[] = [];
  const gst = runGstComplianceMonitor({ vouchers: input.vouchers });
  for (const g of gst.alerts) {
    alerts.push({
      id: g.id,
      domain: "GST",
      severity: g.severity === "CRITICAL" ? "CRITICAL" : g.severity === "WARNING" ? "HIGH" : "MEDIUM",
      title: `[${g.rule}] ${g.title}`,
      actionHint: g.detail,
      exposureInr: g.exposureInr,
    });
  }

  const it = scanTaxAuditRedFlags(input.vouchers);
  for (const f of it.flags) {
    alerts.push({
      id: f.id,
      domain: f.clauseRef.includes("3CD") || f.clauseRef.includes("269") ? "INCOME_TAX_3CD" : "AUDIT",
      severity: f.severity,
      title: `[${f.clauseRef}] ${f.title}`,
      actionHint: f.remediation,
      exposureInr: f.amount,
    });
  }

  if ((input.unpaidOver180Count ?? 0) > 0) {
    alerts.push({
      id: "sec16-180d",
      domain: "GST",
      severity: "CRITICAL",
      title: `${input.unpaidOver180Count} Purchase bill(s) unpaid > 180 days (Rule 37 ITC Reversal)`,
      actionHint: "Open Exceptions Report → FIFO Settlement & View Ledger.",
      exposureInr: input.unpaidOver180ItcRisk ?? 0,
    });
  }

  if ((input.pendingRuleProposals ?? 0) > 0) {
    alerts.push({
      id: "pending-rules",
      domain: "AUDIT",
      severity: "HIGH",
      title: `${input.pendingRuleProposals} Regulatory Rule Update(s) awaiting your confirmation`,
      actionHint: "Open Executive Analytics → Rule Updates to inspect Old vs New diff & Approve/Reject.",
      exposureInr: 0,
    });
  }

  const rank = { CRITICAL: 3, HIGH: 2, MEDIUM: 1 };
  alerts.sort((a, b) => rank[b.severity] - rank[a.severity] || b.exposureInr - a.exposureInr);

  return {
    criticalCount: alerts.filter((a) => a.severity === "CRITICAL").length,
    highCount: alerts.filter((a) => a.severity === "HIGH").length,
    totalCount: alerts.length,
    alerts,
  };
}
