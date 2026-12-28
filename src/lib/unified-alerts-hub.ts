import { runGstComplianceMonitor, type GstMonitorVoucherLike } from "./gst-compliance-monitor";
import { scanTaxAuditRedFlags, type AuditRedFlagVoucherLike } from "./tax-audit-redflags";
import { scanBooksForNoticeRisks } from "./gst-portal-hub";

export interface UnifiedErpAlert {
  id: string;
  domain: "GST" | "INCOME_TAX_3CD" | "TDS" | "AUDIT" | "WORKING_CAPITAL";
  severity: "CRITICAL" | "HIGH" | "MEDIUM";
  likelyNoticeCode?: string;
  title: string;
  actionHint: string;
  exposureInr: number;
}

const TDS_HINT_PATTERNS: Array<{
  section: string;
  ita2025: string;
  re: RegExp;
  singleThreshold: number;
  annualThreshold: number;
  ratePct: number;
}> = [
  { section: "194C", ita2025: "Sec 393(1) Sl. 6(i)", re: /\b(freight|transport|gta|contractor|job\s*work|sub[\s-]*contract|lorry|cartage|labour|security\s*service)\b/i, singleThreshold: 30000, annualThreshold: 100000, ratePct: 2 },
  { section: "194J(b)", ita2025: "Sec 393(1) Sl. 6(iii)", re: /\b(audit\s*fee|ca\s*fee|consultancy|legal\s*fee|advocate|professional\s*fee|retainer|architect|director\s*fee)\b/i, singleThreshold: 50000, annualThreshold: 50000, ratePct: 10 },
  { section: "194I(b)", ita2025: "Sec 393(1) Sl. 2(ii)", re: /\b(office\s*rent|godown\s*rent|warehouse\s*rent|building\s*rent|factory\s*rent|lease\s*rent)\b/i, singleThreshold: 50000, annualThreshold: 600000, ratePct: 10 },
  { section: "194H", ita2025: "Sec 393(1) Sl. 1(ii)", re: /\b(commission|brokerage|agent\s*fee)\b/i, singleThreshold: 20000, annualThreshold: 20000, ratePct: 2 },
  { section: "194T", ita2025: "Sec 393(1) Partner", re: /\b(partner\s*(?:salary|remuneration|commission|interest))\b/i, singleThreshold: 20000, annualThreshold: 20000, ratePct: 10 },
];

export function scanTdsAndNoticeRisks(
  vouchers: Array<GstMonitorVoucherLike & AuditRedFlagVoucherLike & {
    total_amount?: string | number | null;
    payment_status?: string | null;
    eway_bill_no?: string | null;
    is_import?: boolean | null;
    is_rcm?: boolean | null;
    igst_amount?: string | number | null;
    cgst_amount?: string | number | null;
    sgst_amount?: string | number | null;
  }>,
  todayIso = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
): UnifiedErpAlert[] {
  const out: UnifiedErpAlert[] = [];
  const posted = vouchers.filter((v) => !v.status || v.status === "POSTED");
  const todayMs = Date.parse(`${todayIso.slice(0, 10)}T00:00:00Z`) || Date.now();

  // 1. Proactive TDS Deduction Watch (194C / 194J / 194I / 194H / 194T)
  const partyAnnual = new Map<string, { name: string; total: number; matched: (typeof TDS_HINT_PATTERNS)[number]; vouchers: number }>();
  for (const v of posted) {
    if (v.voucher_type !== "PURCHASE" && v.voucher_type !== "EXPENSE" && v.voucher_type !== "JOURNAL") continue;
    const base = Math.abs(Number(v.taxable_amount || 0)) || Math.abs(Number(v.total_amount || 0));
    if (base <= 0) continue;
    const hay = `${v.party_name || ""} ${v.narration || ""}`;
    if (/\btds\b/i.test(hay)) continue; // narration indicates TDS already booked/considered
    const hit = TDS_HINT_PATTERNS.find((p) => p.re.test(hay));
    if (!hit) continue;
    const pName = (v.party_name || "Vendor").trim();
    const k = `${hit.section}::${pName.toLowerCase()}`;
    const prev = partyAnnual.get(k);
    if (prev) {
      prev.total += base;
      prev.vouchers++;
    } else {
      partyAnnual.set(k, { name: pName, total: base, matched: hit, vouchers: 1 });
    }
    if (base > hit.singleThreshold && hit.singleThreshold > 0 && out.length < 15) {
      const estTds = Math.round(base * (hit.ratePct / 100));
      out.push({
        id: `tds-single-${v.id}`,
        domain: "TDS",
        severity: hit.section === "194J(b)" || hit.section === "194I(b)" ? "HIGH" : "MEDIUM",
        likelyNoticeCode: `TDS ${hit.section} / Sec 201(1A)`,
        title: `Verify TDS u/s ${hit.section} on ${v.voucher_number} (${pName})`,
        actionHint: `Base ₹${base.toLocaleString("en-IN")} > ₹${hit.singleThreshold.toLocaleString("en-IN")} threshold (${hit.ita2025}). Est. TDS ~₹${estTds.toLocaleString("en-IN")} (@${hit.ratePct}% — check 1% Ind/HUF or 194C(6) GTA declaration to avoid Sec 40(a)(ia) 30% disallowance & 201(1A) interest).`,
        exposureInr: estTds,
      });
    }
  }

  for (const [, info] of partyAnnual.entries()) {
    if (info.vouchers > 1 && info.total > info.matched.annualThreshold) {
      const estTds = Math.round(info.total * (info.matched.ratePct / 100));
      out.push({
        id: `tds-agg-${info.matched.section}-${info.name.toLowerCase().slice(0, 20)}`,
        domain: "TDS",
        severity: "HIGH",
        likelyNoticeCode: `TDS ${info.matched.section} / Form 26Q`,
        title: `Aggregate TDS threshold breached u/s ${info.matched.section} — ${info.name}`,
        actionHint: `${info.vouchers} bills totaling ₹${Math.round(info.total).toLocaleString("en-IN")} > ₹${info.matched.annualThreshold.toLocaleString("en-IN")}/yr. Verify Form 26Q deduction & Challan 281 deposit (Sec 234E late fee ₹200/day).`,
        exposureInr: estTds,
      });
    }
  }

  // 2. Section 194Q — Purchase of Goods > ₹50 Lakh per supplier
  const vendorPurch = new Map<string, number>();
  for (const v of posted) {
    if (v.voucher_type !== "PURCHASE" || v.is_import) continue;
    const pName = (v.party_name || "").trim();
    if (!pName) continue;
    const amt = Math.abs(Number(v.taxable_amount || 0)) || Math.abs(Number(v.total_amount || 0));
    vendorPurch.set(pName, (vendorPurch.get(pName) ?? 0) + amt);
  }
  for (const [vendor, total] of vendorPurch.entries()) {
    if (total > 5_000_000) {
      const excess = total - 5_000_000;
      const estTds = Math.round(excess * 0.001);
      out.push({
        id: `tds-194q-${vendor.toLowerCase().slice(0, 20)}`,
        domain: "TDS",
        severity: "HIGH",
        likelyNoticeCode: "TDS 194Q / 26Q Notice",
        title: `Sec 194Q check: Purchases from ${vendor} = ₹${Math.round(total).toLocaleString("en-IN")} (> ₹50L)`,
        actionHint: `If your previous-year turnover > ₹10 Cr, deduct 0.1% TDS (est. ₹${estTds.toLocaleString("en-IN")}) on ₹${Math.round(excess).toLocaleString("en-IN")} excess to avoid 30% disallowance.`,
        exposureInr: estTds,
      });
    }
  }

  // 3. Sec 43B(h) MSME Payment > 45 Days Reminder
  const msmeOverdue = posted.filter((v) => {
    if (v.voucher_type !== "PURCHASE" || String(v.payment_status || "").toUpperCase() === "PAID") return false;
    if (!/\b(msme|udyam|micro|small\s*ent)\b/i.test(`${v.party_name || ""} ${v.narration || ""}`)) return false;
    const ms = Date.parse(`${String(v.posting_date || "").slice(0, 10)}T00:00:00Z`);
    return Number.isFinite(ms) && (todayMs - ms) / 86400000 > 45;
  });
  if (msmeOverdue.length > 0) {
    const exp = msmeOverdue.reduce((s, v) => s + Math.abs(Number(v.total_amount || 0)), 0);
    out.push({
      id: "sec43bh-msme-overdue",
      domain: "INCOME_TAX_3CD",
      severity: "CRITICAL",
      likelyNoticeCode: "Sec 43B(h) / Form 3CD Cl. 22",
      title: `${msmeOverdue.length} MSME/Udyam bill(s) unpaid > 45 days (Sec 43B(h) disallowance)`,
      actionHint: "Settle before FY close to claim expense deduction in the same year and avoid MSMED Act Sec 16 compound interest.",
      exposureInr: Math.round(exp),
    });
  }

  // 4. GST Portal Legal Notice Triggers (ASMT-10 / DRC-01C / Rule 37 / Rule 138)
  const gstNoticeTriggers = scanBooksForNoticeRisks(
    posted.map((v) => ({
      ...v,
      status: v.status || "POSTED",
    })),
    todayIso
  );
  for (const t of gstNoticeTriggers.slice(0, 12)) {
    out.push({
      id: `gst-notice-${t.id}`,
      domain: "GST",
      severity: t.severity === "HIGH" ? "CRITICAL" : "HIGH",
      likelyNoticeCode: t.likelyNoticeForm,
      title: `[Notice Risk: ${t.likelyNoticeForm}] ${t.voucherNumber} (${t.period || "Period"})`,
      actionHint: t.summary,
      exposureInr: t.riskAmount,
    });
  }

  return out;
}

export function buildUnifiedErpAlerts(input: {
  vouchers: Array<GstMonitorVoucherLike & AuditRedFlagVoucherLike & {
    total_amount?: string | number | null;
    payment_status?: string | null;
    eway_bill_no?: string | null;
    is_import?: boolean | null;
    is_rcm?: boolean | null;
    igst_amount?: string | number | null;
    cgst_amount?: string | number | null;
    sgst_amount?: string | number | null;
  }>;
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
      likelyNoticeCode: g.rule,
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
      likelyNoticeCode: f.clauseRef,
      title: `[${f.clauseRef}] ${f.title}`,
      actionHint: f.remediation,
      exposureInr: f.amount,
    });
  }

  // Merge TDS + Sec 43B(h) + GST Portal Legal Notice triggers
  alerts.push(...scanTdsAndNoticeRisks(input.vouchers));

  if ((input.unpaidOver180Count ?? 0) > 0) {
    alerts.push({
      id: "sec16-180d",
      domain: "GST",
      severity: "CRITICAL",
      likelyNoticeCode: "Rule 37 / DRC-01C",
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
