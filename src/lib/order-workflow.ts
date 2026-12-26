import type { EntityFeatureFlags } from "./features";

export type OrderPipelineStage =
  | "PROFORMA_INVOICE"
  | "SALES_ORDER"
  | "SALES_INVOICE"
  | "PURCHASE_REQUIREMENT"
  | "PURCHASE_ORDER"
  | "PURCHASE_BILL";

export interface OrderStageSpec {
  stage: OrderPipelineStage;
  chain: "SALES" | "PURCHASE";
  step: 1 | 2 | 3;
  prefix: string;
  label: string;
  shortLabel: string;
  voucherType: "SALES" | "PURCHASE" | "SALES_ORDER" | "PURCHASE_ORDER";
  voucherSubType: string;
  status: "OPTIONAL" | "POSTED";
  upstreamStages: OrderPipelineStage[];
  nextStage: OrderPipelineStage | null;
}

export const ORDER_PIPELINE_SPECS: Record<OrderPipelineStage, OrderStageSpec> = {
  PROFORMA_INVOICE: {
    stage: "PROFORMA_INVOICE",
    chain: "SALES",
    step: 1,
    prefix: "PI",
    label: "Proforma Invoice (PI)",
    shortLabel: "PI",
    voucherType: "SALES",
    voucherSubType: "PROFORMA_INVOICE",
    status: "OPTIONAL",
    upstreamStages: [],
    nextStage: "SALES_ORDER",
  },
  SALES_ORDER: {
    stage: "SALES_ORDER",
    chain: "SALES",
    step: 2,
    prefix: "SO",
    label: "Sales Order (SO)",
    shortLabel: "SO",
    voucherType: "SALES_ORDER",
    voucherSubType: "SALES_ORDER",
    status: "OPTIONAL",
    upstreamStages: ["PROFORMA_INVOICE"],
    nextStage: "SALES_INVOICE",
  },
  SALES_INVOICE: {
    stage: "SALES_INVOICE",
    chain: "SALES",
    step: 3,
    prefix: "INV",
    label: "Sales Invoice (Tax Invoice)",
    shortLabel: "INV",
    voucherType: "SALES",
    voucherSubType: "Sales Invoice",
    status: "POSTED",
    upstreamStages: ["SALES_ORDER", "PROFORMA_INVOICE"],
    nextStage: null,
  },
  PURCHASE_REQUIREMENT: {
    stage: "PURCHASE_REQUIREMENT",
    chain: "PURCHASE",
    step: 1,
    prefix: "PR",
    label: "Purchase Requirement (Requisition)",
    shortLabel: "PR",
    voucherType: "PURCHASE_ORDER",
    voucherSubType: "PURCHASE_REQUIREMENT",
    status: "OPTIONAL",
    upstreamStages: [],
    nextStage: "PURCHASE_ORDER",
  },
  PURCHASE_ORDER: {
    stage: "PURCHASE_ORDER",
    chain: "PURCHASE",
    step: 2,
    prefix: "PO",
    label: "Purchase Order (PO)",
    shortLabel: "PO",
    voucherType: "PURCHASE_ORDER",
    voucherSubType: "PURCHASE_ORDER",
    status: "OPTIONAL",
    upstreamStages: ["PURCHASE_REQUIREMENT"],
    nextStage: "PURCHASE_BILL",
  },
  PURCHASE_BILL: {
    stage: "PURCHASE_BILL",
    chain: "PURCHASE",
    step: 3,
    prefix: "PUR",
    label: "Purchase Bill",
    shortLabel: "PUR",
    voucherType: "PURCHASE",
    voucherSubType: "Purchase Bill",
    status: "POSTED",
    upstreamStages: ["PURCHASE_ORDER", "PURCHASE_REQUIREMENT"],
    nextStage: null,
  },
};

/** Optional Order-to-Cash & Procure-to-Pay workflow runs strictly when enabled in Company F11 features. */
export function isOrderPipelineEnabled(flags?: Partial<EntityFeatureFlags> | null): boolean {
  return Boolean(flags?.orderProcessing);
}

export interface VoucherLikeForPipeline {
  id: string;
  entity_id?: string | null;
  voucher_number: string;
  voucher_type: string;
  voucher_sub_type?: string | null;
  status?: string | null;
  posting_date: string;
  party_name?: string | null;
  party_gstin?: string | null;
  place_of_supply?: string | null;
  total_amount?: string | number | null;
  narration?: string | null;
}

export function classifyVoucherOrderStage(v: VoucherLikeForPipeline): OrderPipelineStage | null {
  const vt = String(v.voucher_type || "").toUpperCase();
  const sub = String(v.voucher_sub_type || "").toUpperCase();
  const vno = String(v.voucher_number || "").toUpperCase();
  const st = String(v.status || "").toUpperCase();

  if (vt === "SALES_ORDER" || (vt === "SALES" && /SALES_ORDER|^SO[-/]/.test(sub))) {
    return "SALES_ORDER";
  }
  if (vt === "SALES" && (sub.includes("PROFORMA") || vno.startsWith("PI-") || vno.startsWith("PI/")) && st !== "CANCELLED") {
    return "PROFORMA_INVOICE";
  }
  if (vt === "PURCHASE_ORDER" && (sub.includes("REQUIRE") || sub.includes("REQUISITION") || vno.startsWith("PR-") || vno.startsWith("PR/"))) {
    return "PURCHASE_REQUIREMENT";
  }
  if (vt === "PURCHASE_ORDER") {
    return "PURCHASE_ORDER";
  }
  return null;
}

/**
 * Returns open upstream documents eligible to auto-fill a target document stage.
 * - Creating Sales Order      -> lists Proforma Invoices (PI)
 * - Creating Sales Invoice    -> lists Sales Orders (SO) and Proforma Invoices (PI)
 * - Creating Purchase Order   -> lists Purchase Requirements (PR)
 * - Creating Purchase Bill    -> lists Purchase Orders (PO) and Purchase Requirements (PR)
 */
export function getUpstreamCandidates<T extends VoucherLikeForPipeline>(
  vouchers: T[],
  targetStage: OrderPipelineStage,
  entityId?: string
): Array<T & { detectedStage: OrderPipelineStage }> {
  const allowed = new Set(ORDER_PIPELINE_SPECS[targetStage].upstreamStages);
  if (allowed.size === 0) return [];
  return vouchers
    .filter((v) => {
      if (entityId && v.entity_id && v.entity_id !== entityId) return false;
      if (String(v.status || "").toUpperCase() === "CANCELLED") return false;
      const st = classifyVoucherOrderStage(v);
      return Boolean(st && allowed.has(st));
    })
    .map((v) => ({ ...v, detectedStage: classifyVoucherOrderStage(v)! }))
    .sort((a, b) => (b.posting_date || "").localeCompare(a.posting_date || ""));
}
