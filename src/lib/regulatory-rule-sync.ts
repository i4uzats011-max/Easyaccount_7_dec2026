import crypto from "node:crypto";

export interface RegulatoryRulePack {
  domain: "INCOME_TAX" | "TDS_TCS" | "GST";
  version: string;
  effectiveFrom: string;
  notificationRef: string;
  sourceUrl: string;
  summary: string;
  keyRules: Record<string, string | number>;
}

/**
 * Baseline Canonical Regulatory Rule Packs (Income Tax Act 1961 & 2025, TDS/TCS, CGST Act 2017).
 * Versioned with SHA-256 integrity hash so updates triggered by notifications/CBIC/CBDT circulars
 * are tracked deterministically without silently breaking historical financial years.
 */
export const BASELINE_REGULATORY_PACKS: RegulatoryRulePack[] = [
  {
    domain: "INCOME_TAX",
    version: "IT-2026.04",
    effectiveFrom: "2026-04-01",
    notificationRef: "Finance Act 2025 / Income-tax Act 2025 Transition",
    sourceUrl: "https://incometaxindia.gov.in/",
    summary: "New Regime 115BAC ₹12L 87A rebate, Domestic Co. 115BAA 22% (+10% SC +4% Cess), Sec 208 Advance Tax 15/45/75/100%, Sec 43B(h) 45d MSME.",
    keyRules: {
      sec87ARebateNewRegimeInr: 1200000,
      company115baaRatePct: 22,
      surcharge115baaPct: 10,
      healthEducationCessPct: 4,
      sec40A3CashLimitInr: 10000,
      sec269SSLoanCashLimitInr: 20000,
      sec269STCashReceiptLimitInr: 200000,
    },
  },
  {
    domain: "TDS_TCS",
    version: "TDS-2026.04",
    effectiveFrom: "2026-04-01",
    notificationRef: "CBDT / TRACES — Forms 26Q, 24Q, 27Q & 27EQ (ITA 2025 Sec 393/394)",
    sourceUrl: "https://www.tdscpc.gov.in/",
    summary: "Sec 194C (1%/2%), 194J (2%/10% ≥ ₹50k), 194H (2% ≥ ₹20k), 194I (2%/10% ≥ ₹50k/mo), 194Q (0.1% > ₹50L, 5% no-PAN cap), 194T (10% ≥ ₹20k), TCS 206C(1)/394 Scrap 2% (Apr 2026; 206C(1H) omitted Apr 2025).",
    keyRules: {
      sec194HRatePct: 2,
      sec194HThresholdInr: 20000,
      sec194JTechPct: 2,
      sec194JProfPct: 10,
      sec194JThresholdInr: 50000,
      sec194IThresholdAnnualInr: 600000,
      sec194TRatePct: 10,
      sec194QRatePct: 0.1,
      sec194QNoPanPct: 5,
      sec194QThresholdInr: 5000000,
      sec206C1ScrapPct: 2,
      sec206AANoPanPct: 20,
      sec234ELateFeePerDayInr: 200,
    },
  },
  {
    domain: "GST",
    version: "GST-2026.04",
    effectiveFrom: "2026-04-01",
    notificationRef: "CBIC CGST Rules — IMS, GSTR-1A, Rule 88A, Rule 86B, Rule 48(4), Sec 16(2)",
    sourceUrl: "https://cbic-gst.gov.in/",
    summary: "GST 2.0 slabs (0%/5%/18%/40% w.e.f. 22-Sep-2025), E-Invoicing > ₹5 Cr, GSTR-9 > ₹2 Cr, GSTR-9C > ₹5 Cr, Rule 86B 1% cash (> ₹50L/mo), Rule 37 180-day reversal, Rule 88A ITC set-off, E-Way Bill ≥ ₹50,000.",
    keyRules: {
      eInvoiceTurnoverLimitInr: 50000000,
      gstr9ThresholdInr: 20000000,
      gstr9cThresholdInr: 50000000,
      rule86bMonthlyThresholdInr: 5000000,
      rule37PaymentDaysLimit: 180,
      ewayBillThresholdInr: 50000,
      sec50LateInterestPct: 18,
    },
  },
];

export function computeRulePackHash(packs: RegulatoryRulePack[]): string {
  return crypto.createHash("sha256").update(JSON.stringify(packs)).digest("hex");
}
