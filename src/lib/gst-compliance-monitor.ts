/**
 * Automated GST Compliance Monitoring & Risk Engine (CGST Act 2017)
 * Checks:
 * - Sec 17(5) Blocked Credit risks (motor vehicles, food/catering, club/membership, gifts, construction)
 * - Rule 86B (Monthly taxable turnover > ₹50L → minimum 1% cash liability check)
 * - E-Invoicing IRN applicability (AATO > ₹5 Cr u/r 48(4))
 * - RCM Self-Invoice exposure (GTA, Legal/Advocate, Director fees, Sponsorship, Import of Services)
 * - Upcoming statutory filing calendar alerts
 */

export interface GstMonitorVoucherLike {
  id: string;
  voucher_number: string;
  voucher_type: string;
  posting_date: string;
  party_name?: string | null;
  narration?: string | null;
  taxable_amount?: string | number | null;
  gst_amount?: string | number | null;
  is_rcm?: boolean | null;
  is_eligible_for_itc?: boolean | null;
  irn_no?: string | null;
  party_gstin?: string | null;
  status?: string | null;
}

export interface GstComplianceAlert {
  id: string;
  severity: "CRITICAL" | "WARNING" | "INFO";
  rule: string;
  title: string;
  detail: string;
  exposureInr: number;
}

export function runGstComplianceMonitor(input: {
  vouchers: GstMonitorVoucherLike[];
  annualTurnoverOverride?: number;
  todayIso?: string;
}) {
  const active = input.vouchers.filter((v) => !v.status || v.status === "POSTED");
  const alerts: GstComplianceAlert[] = [];

  const annualTurnover =
    input.annualTurnoverOverride ??
    active
      .filter((v) => v.voucher_type === "SALES")
      .reduce((s, v) => s + Math.max(0, Number(v.taxable_amount || 0)), 0);

  // 1. E-Invoicing Rule 48(4) (> ₹5 Cr AATO) — flag POSTED B2B invoices missing IRN (not drafts)
  const missingIrnB2b = active.filter(
    (v) =>
      v.voucher_type === "SALES" &&
      Boolean(v.party_gstin && v.party_gstin.trim().length === 15) &&
      !v.irn_no?.trim()
  );
  if (annualTurnover > 50_000_000 && missingIrnB2b.length > 0) {
    alerts.push({
      id: "einvoice-irn",
      severity: "CRITICAL",
      rule: "Rule 48(4) E-Invoicing",
      title: `${missingIrnB2b.length} B2B invoice(s) missing IRN (> ₹5 Cr turnover)`,
      detail: "Invoices without valid IRN are invalid u/r 48(5) — buyers lose ITC.",
      exposureInr: missingIrnB2b.reduce((s, v) => s + Number(v.gst_amount || 0), 0),
    });
  }

  // 1b. Rule 46 / Notification 78/2020 HSN 6-digit mandate (> ₹5 Cr AATO)
  if (annualTurnover > 50_000_000) {
    alerts.push({
      id: "rule46-hsn6",
      severity: "INFO",
      rule: "Rule 46 HSN (6-Digit)",
      title: "Turnover > ₹5 Cr — 6-digit HSN/SAC mandatory on all B2B & B2C invoices",
      detail: "Verify all item masters and GSTR-1 Table 12 HSN summary carry valid 6-digit HSN codes (8-digit for exports/imports).",
      exposureInr: 0,
    });
  }

  // 2. Rule 86B check (> ₹50L taxable sales in any single month)
  const salesByMonth = new Map<string, number>();
  for (const v of active) {
    if (v.voucher_type !== "SALES") continue;
    const m = String(v.posting_date || "").slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) continue;
    salesByMonth.set(m, (salesByMonth.get(m) ?? 0) + Number(v.taxable_amount || 0));
  }
  for (const [m, tx] of salesByMonth.entries()) {
    if (tx > 5_000_000) {
      alerts.push({
        id: `rule86b-${m}`,
        severity: "WARNING",
        rule: "Rule 86B (1% Cash Rule)",
        title: `Month ${m} taxable supply ₹${tx.toLocaleString("en-IN")} > ₹50 Lakh`,
        detail: "Max 99% output liability can be paid via ITC; verify min 1% paid in Cash unless exempt (income tax/refund/export).",
        exposureInr: Math.round(tx * 0.0018),
      });
    }
  }

  // 3. Sec 17(5) Blocked Credit Detector
  const BLOCKED_RE = /\b(motor\s*car|passenger\s*vehicle|catering|food|restaurant|club\s*membership|gym|gift|diwali\s*gift|personal\s*expense|health\s*club|life\s*insurance)\b/i;
  for (const v of active) {
    if (v.voucher_type !== "PURCHASE" && v.voucher_type !== "EXPENSE" && v.voucher_type !== "JOURNAL") continue;
    if (v.is_eligible_for_itc === false) continue;
    const gst = Number(v.gst_amount || 0);
    if (gst <= 0) continue;
    if (BLOCKED_RE.test(`${v.party_name || ""} ${v.narration || ""}`)) {
      alerts.push({
        id: `sec175-${v.id}`,
        severity: "WARNING",
        rule: "Sec 17(5) Blocked Credit",
        title: `Check ITC eligibility on ${v.voucher_number} (${v.party_name || "Expense"})`,
        detail: "Description matches blocked-credit category (food/car/club/gift/insurance). Reverse in GSTR-3B Table 4(B)(1) if ineligible.",
        exposureInr: gst,
      });
    }
  }

  // 4. RCM Self-Invoice check (GTA, Advocate/Legal, Director sitting fee, Sponsorship)
  const RCM_HINT_RE = /\b(gta|goods\s*transport|freight\s*transport|advocate|legal\s*fee|director\s*remuneration|sitting\s*fee|sponsorship|security\s*service)\b/i;
  for (const v of active) {
    if (v.voucher_type !== "PURCHASE" && v.voucher_type !== "EXPENSE" && v.voucher_type !== "JOURNAL") continue;
    if (v.is_rcm) continue;
    if (RCM_HINT_RE.test(`${v.party_name || ""} ${v.narration || ""}`)) {
      alerts.push({
        id: `rcm-hint-${v.id}`,
        severity: "INFO",
        rule: "Sec 9(3) RCM Review",
        title: `Potential RCM service on ${v.voucher_number} (${v.party_name || "Vendor"})`,
        detail: "Verify whether GST applies under Reverse Charge (pay in cash in 3B Table 3.1(d) & claim ITC if eligible).",
        exposureInr: Math.round(Number(v.taxable_amount || 0) * 0.05),
      });
    }
  }

  // 5. Upcoming Statutory Filing Calendar (exact days in current month, no hardcoded 30-day drift)
  const today = input.todayIso
    ? new Date(`${input.todayIso.slice(0, 10)}T00:00:00Z`)
    : new Date(Date.now() + 330 * 60_000);
  const day = today.getUTCDate();
  const daysInCurMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0)).getUTCDate();
  const calendar = [
    { form: "GSTR-7 / GSTR-8", dueDay: 10, note: "TDS / TCS monthly deposit" },
    { form: "GSTR-1", dueDay: 11, note: "Outward supplies (Monthly)" },
    { form: "IFF / GSTR-5 / GSTR-6", dueDay: 13, note: "QRMP B2B / NRTP / ISD" },
    { form: "GSTR-2B Freeze", dueDay: 14, note: "Verify IMS Accept/Reject before 2B" },
    { form: "GSTR-3B", dueDay: 20, note: "Summary return & cash tax payment" },
  ].map((c) => ({
    ...c,
    daysLeft: c.dueDay >= day ? c.dueDay - day : c.dueDay + (daysInCurMonth - day),
  }));

  return {
    annualTurnover,
    criticalCount: alerts.filter((a) => a.severity === "CRITICAL").length,
    warningCount: alerts.filter((a) => a.severity === "WARNING").length,
    alerts,
    calendar,
  };
}
