import { extractCleanHsCode } from "./hsn-catalog";
import { getStandardUnitConversionFactor } from "./unit-conversion";

export type ConditionalGstRuleType =
  | "VALUE_THRESHOLD_PER_PIECE"
  | "VALUE_THRESHOLD_PER_PAIR"
  | "VALUE_THRESHOLD_PER_DAY"
  | "WEIGHT_BASED_CESS"
  | "AD_VALOREM_CESS"
  | "MIXED_CESS_ALERT";

export interface ConditionalGstEvaluation {
  hasConditionalRule: boolean;
  ruleType?: ConditionalGstRuleType;
  gstRateOverride?: number;
  cessPct: number;
  cessAmountPerBill: number;
  cessPerUnit?: number;
  cessUnit?: string;
  label: string;
  notificationNo: string;
  penaltyRiskNote: string;
  auditAction: "OK" | "RATE_THRESHOLD_APPLIED" | "CESS_REQUIRED" | "VERIFY_SUBCLASS";
}

/**
 * Evaluates official Indian GST conditional rate structures:
 * - Value-threshold slabs (per piece / per pair / per day — e.g., Apparel Ch.61-63 ₹1,000 rule, Footwear Ch.64 history, Hotel 996311 ₹7,500 rule)
 * - Weight-based specific cess (e.g., Coal/Lignite/Peat 2701-2703: ₹400 / MT, auto-converted from KGS/GMS/QTL via exact math)
 * - Ad-valorem / mixed compensation cess (e.g., 220210 Aerated water +12%, 8703 Motor vehicles +1%-22%, 2401-2404 Tobacco / 21069020 Pan Masala)
 *
 * Returns null/hasConditionalRule=false when standard flat HSN slab applies.
 */
export function evaluateConditionalHsnGstRule(params: {
  hsnCode: string;
  asOfDate?: string | null;
  unitPriceInr?: number | null;
  qty?: number | null;
  unitCode?: string | null;
}): ConditionalGstEvaluation {
  const code = extractCleanHsCode(params.hsnCode);
  const date =
    params.asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(params.asOfDate)
      ? params.asOfDate
      : new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const unitPrice = Number(params.unitPriceInr ?? 0);
  const qty = Math.max(0, Number(params.qty ?? 0));
  const unit = String(params.unitCode ?? "").trim().toUpperCase();
  const baseRisk =
    "Wrong GST rate or missed Cess can attract Sec 50 interest (18% p.a.) & Sec 73/74 demand penalty.";

  if (code.length < 2) {
    return { hasConditionalRule: false, cessPct: 0, cessAmountPerBill: 0, label: "", notificationNo: "", penaltyRiskNote: "", auditAction: "OK" };
  }

  // 1) Apparel / Readymade Garments (Ch.61, 62 — GST 2.0 w.e.f. 2025-09-22: ≤ ₹2,500 = 5%, > ₹2,500 = 18%; historical ₹1,000 = 5%/12%)
  const ch2 = code.slice(0, 2);
  if ((ch2 === "61" || ch2 === "62") && code.length >= 4) {
    const isGst20 = date >= "2025-09-22";
    const thresh = isGst20 ? 2500 : 1000;
    const highRate = isGst20 ? 18 : 12;
    if (unitPrice > 0) {
      const rate = unitPrice <= thresh ? 5 : highRate;
      return {
        hasConditionalRule: true,
        ruleType: "VALUE_THRESHOLD_PER_PIECE",
        gstRateOverride: rate,
        cessPct: 0,
        cessAmountPerBill: 0,
        label:
          unitPrice <= thresh
            ? `Apparel ₹${unitPrice.toFixed(2)}/pc ≤ ₹${thresh.toLocaleString("en-IN")} → 5% GST`
            : `Apparel ₹${unitPrice.toFixed(2)}/pc > ₹${thresh.toLocaleString("en-IN")} → ${highRate}% GST`,
        notificationNo: isGst20
          ? "GST 2.0 Notification No. 09/2025-CT(Rate) w.e.f. 2025-09-22"
          : "Notification No. 01/2017-CT(Rate) (pre-GST 2.0)",
        penaltyRiskNote: baseRisk,
        auditAction: "RATE_THRESHOLD_APPLIED",
      };
    }
    return {
      hasConditionalRule: true,
      ruleType: "VALUE_THRESHOLD_PER_PIECE",
      cessPct: 0,
      cessAmountPerBill: 0,
      label: `Value-based slab: ≤ ₹${thresh.toLocaleString("en-IN")}/pc = 5% | > ₹${thresh.toLocaleString("en-IN")}/pc = ${highRate}% (enter unit rate to auto-apply)`,
      notificationNo: isGst20
        ? "GST 2.0 Notification No. 09/2025-CT(Rate)"
        : "Notification No. 01/2017-CT(Rate)",
      penaltyRiskNote: baseRisk,
      auditAction: "VERIFY_SUBCLASS",
    };
  }

  // 2) Footwear (Ch.64 — GST 2.0 w.e.f. 2025-09-22: ≤ ₹2,500/pair = 5%, > ₹2,500 = 18%; 2022–2025-09-21 unified 12%)
  if (ch2 === "64" && code.length >= 4) {
    if (date >= "2025-09-22") {
      if (unitPrice > 0) {
        const rate = unitPrice <= 2500 ? 5 : 18;
        return {
          hasConditionalRule: true,
          ruleType: "VALUE_THRESHOLD_PER_PAIR",
          gstRateOverride: rate,
          cessPct: 0,
          cessAmountPerBill: 0,
          label: `Footwear ₹${unitPrice.toFixed(2)}/pair ${unitPrice <= 2500 ? "≤" : ">"} ₹2,500 → ${rate}% GST (GST 2.0)`,
          notificationNo: "GST 2.0 Notification No. 09/2025-CT(Rate) w.e.f. 2025-09-22",
          penaltyRiskNote: baseRisk,
          auditAction: "RATE_THRESHOLD_APPLIED",
        };
      }
      return {
        hasConditionalRule: true,
        ruleType: "VALUE_THRESHOLD_PER_PAIR",
        cessPct: 0,
        cessAmountPerBill: 0,
        label: "Footwear (GST 2.0): ≤ ₹2,500/pair = 5% | > ₹2,500/pair = 18% (enter unit rate to auto-apply)",
        notificationNo: "GST 2.0 Notification No. 09/2025-CT(Rate) w.e.f. 2025-09-22",
        penaltyRiskNote: baseRisk,
        auditAction: "VERIFY_SUBCLASS",
      };
    }
    if (date >= "2022-01-01") {
      return {
        hasConditionalRule: true,
        ruleType: "VALUE_THRESHOLD_PER_PAIR",
        gstRateOverride: 12,
        cessPct: 0,
        cessAmountPerBill: 0,
        label: "Footwear unified 12% (01 Jan 2022 – 21 Sep 2025, legacy pre-GST 2.0)",
        notificationNo: "Notification No. 21/2021-CT(Rate) w.e.f. 2022-01-01",
        penaltyRiskNote: baseRisk,
        auditAction: "RATE_THRESHOLD_APPLIED",
      };
    }
    const thresh = date >= "2018-07-27" ? 1000 : 500;
    const rate = unitPrice > 0 ? (unitPrice <= thresh ? 5 : 18) : 5;
    return {
      hasConditionalRule: true,
      ruleType: "VALUE_THRESHOLD_PER_PAIR",
      gstRateOverride: unitPrice > 0 ? rate : undefined,
      cessPct: 0,
      cessAmountPerBill: 0,
      label: `Historical Footwear (${date}): ≤ ₹${thresh}/pair = 5% | > ₹${thresh}/pair = 18%`,
      notificationNo:
        date >= "2018-07-27" ? "Notification No. 18/2018-CT(Rate)" : "Notification No. 01/2017-CT(Rate)",
      penaltyRiskNote: baseRisk,
      auditAction: unitPrice > 0 ? "RATE_THRESHOLD_APPLIED" : "VERIFY_SUBCLASS",
    };
  }

  // 3) Hotel Accommodation (SAC 996311 — GST 2.0 w.e.f. 2025-09-22: ≤ ₹7,500/day = 5% w/o ITC | > ₹7,500 = 18%)
  if (code.startsWith("996311") || code === "9963") {
    if (code.startsWith("996311")) {
      const isGst20 = date >= "2025-09-22";
      const lowRate = isGst20 ? 5 : 12;
      if (unitPrice > 0) {
        let rate = lowRate;
        if (unitPrice > 7500) rate = 18;
        else if (date < "2022-07-18" && unitPrice <= 1000) rate = 0;
        return {
          hasConditionalRule: true,
          ruleType: "VALUE_THRESHOLD_PER_DAY",
          gstRateOverride: rate,
          cessPct: 0,
          cessAmountPerBill: 0,
          label: `Hotel Room ₹${unitPrice.toFixed(2)}/day → ${rate}% GST (threshold ₹7,500/night${isGst20 ? ", GST 2.0" : ""})`,
          notificationNo: isGst20
            ? "GST 2.0 Notification No. 09/2025-CT(Rate) / 15/2025-CT(Rate)"
            : date >= "2022-07-18"
              ? "Notification No. 03/2022-CT(Rate)"
              : "Notification No. 11/2017-CT(Rate)",
          penaltyRiskNote: baseRisk,
          auditAction: "RATE_THRESHOLD_APPLIED",
        };
      }
      return {
        hasConditionalRule: true,
        ruleType: "VALUE_THRESHOLD_PER_DAY",
        cessPct: 0,
        cessAmountPerBill: 0,
        label: `Hotel Tariff Rule: ≤ ₹7,500/day = ${lowRate}% | > ₹7,500/day = 18%${isGst20 ? " (GST 2.0)" : ""}`,
        notificationNo: isGst20 ? "GST 2.0 Notification No. 15/2025-CT(Rate)" : "Notification No. 03/2022-CT(Rate)",
        penaltyRiskNote: baseRisk,
        auditAction: "VERIFY_SUBCLASS",
      };
    }
  }

  // 4) Coal, Lignite, Peat (2701 / 2702 / 2703) — ₹400 / MT weight-based compensation cess
  if (code.startsWith("2701") || code.startsWith("2702") || code.startsWith("2703")) {
    let mtQty = 0;
    if (qty > 0 && unit) {
      const toMt = getStandardUnitConversionFactor(unit, "MT");
      if (toMt !== null) mtQty = qty * toMt;
    }
    const cessAmt = mtQty > 0 ? Number((mtQty * 400).toFixed(2)) : 0;
    return {
      hasConditionalRule: true,
      ruleType: "WEIGHT_BASED_CESS",
      gstRateOverride: 5,
      cessPct: 0,
      cessPerUnit: 400,
      cessUnit: "MT",
      cessAmountPerBill: cessAmt,
      label:
        mtQty > 0
          ? `Coal/Lignite Cess: ₹400/MT × ${mtQty.toFixed(4)} MT = ₹${cessAmt.toFixed(2)} + 5% GST`
          : "Coal/Lignite Cess: 5% GST + ₹400/MT weight-based Compensation Cess (verify MT/KGS)",
      notificationNo: "Notification No. 01/2017-Compensation Cess (Rate) (verify GST 2.0 subsumption if ≥ 2025-09-22)",
      penaltyRiskNote: baseRisk,
      auditAction: "CESS_REQUIRED",
    };
  }

  // 5) Aerated / Carbonated Waters (220210xx) — GST 2.0 40% demerit slab (pre-2025-09-22: 28% + 12% Cess)
  if (code.startsWith("220210") || code === "2202") {
    const isGst20 = date >= "2025-09-22";
    return {
      hasConditionalRule: true,
      ruleType: "AD_VALOREM_CESS",
      gstRateOverride: isGst20 ? 40 : undefined,
      cessPct: isGst20 ? 0 : 12,
      cessAmountPerBill:
        !isGst20 && unitPrice > 0 && qty > 0 ? Number(((unitPrice * qty * 12) / 100).toFixed(2)) : 0,
      label: isGst20
        ? "Aerated/Carbonated Drink: Rare 40% GST 2.0 demerit slab (12% Cess subsumed w.e.f. 2025-09-22)"
        : "Aerated/Carbonated Drink: Pre-GST 2.0 28% + 12% Compensation Cess",
      notificationNo: isGst20
        ? "GST 2.0 Notification No. 09/2025-CT(Rate)"
        : "Notification No. 01/2017-Compensation Cess (Rate)",
      penaltyRiskNote: baseRisk,
      auditAction: "CESS_REQUIRED",
    };
  }

  // 6) Motor Cars / Passenger Vehicles (8703) — 1% to 22% Compensation Cess
  if (code.startsWith("8703")) {
    return {
      hasConditionalRule: true,
      ruleType: "MIXED_CESS_ALERT",
      cessPct: 0,
      cessAmountPerBill: 0,
      label: "Motor Vehicle Cess Alert: Verify cc/length/fuel class (1%–22% Comp. Cess / EV 5% zero cess / GST 2.0 slab)",
      notificationNo: "Notification No. 01/2017-Compensation Cess (Rate)",
      penaltyRiskNote: baseRisk,
      auditAction: "CESS_REQUIRED",
    };
  }

  // 7) Tobacco / Cigarettes / Pan Masala (2401–2404, 21069020)
  if (/^(2401|2402|2403|2404|21069020)/.test(code)) {
    return {
      hasConditionalRule: true,
      ruleType: "MIXED_CESS_ALERT",
      cessPct: 0,
      cessAmountPerBill: 0,
      label: "Tobacco / Pan Masala Cess Alert: Specific per-stick/pack/kg + ad-valorem Compensation Cess applies",
      notificationNo: "Notification No. 01/2017-Compensation Cess (Rate) (amended periodically)",
      penaltyRiskNote: baseRisk,
      auditAction: "CESS_REQUIRED",
    };
  }

  return {
    hasConditionalRule: false,
    cessPct: 0,
    cessAmountPerBill: 0,
    label: "",
    notificationNo: "",
    penaltyRiskNote: "",
    auditAction: "OK",
  };
}
