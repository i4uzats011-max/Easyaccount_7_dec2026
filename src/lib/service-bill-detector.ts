export type BillClassification = "SERVICE_BILL" | "GOODS_BILL";

export interface ServiceBillDetectionResult {
  billKind: BillClassification;
  recommendedVoucherType: "JOURNAL" | "PURCHASE";
  recommendedSubType: "Service Bill JV" | "";
  confidence: number;
  reason: string;
  suggestedTds: { section: string; ratePct: number; label: string } | null;
}

const SERVICE_KEYWORDS: Array<{
  re: RegExp;
  label: string;
  tds?: { section: string; ratePct: number; label: string };
}> = [
  {
    re: /\b(professional\s*fees?|consultancy|consulting|ca\s*fees?|audit\s*fees?|statutory\s*audit|tax\s*audit|legal\s*fees?|advocate|lawyer|retainer(?:ship)?|architect|technical\s*service|engineering\s*service|accounting\s*service)\b/i,
    label: "Professional / Audit / Legal Service",
    tds: { section: "194J", ratePct: 10, label: "Sec 194J (10%)" },
  },
  {
    re: /\b(freight|transport(?:ation)?|logistics|cha\b|clearing\s*(?:&|and)?\s*forwarding|cfs\s*charges?|thc\s*charges?|do\s*charges?|delivery\s*order\s*charges?|handling\s*charges?|detention\s*charges?|demurrage|liner\s*charges?|shipping\s*charges?|ocean\s*freight|air\s*freight|courier|lorry|cartage|hamali|loading\s*unloading)\b/i,
    label: "Freight / CHA / Logistics Service",
    tds: { section: "194C", ratePct: 2, label: "Sec 194C (2% / 1% Ind.)" },
  },
  {
    re: /\b(office\s*rent|warehouse\s*rent|godown\s*rent|lease\s*rent(?:al)?|rental\s*charges?|monthly\s*rent|building\s*rent)\b/i,
    label: "Rent / Lease Service",
    tds: { section: "194I", ratePct: 10, label: "Sec 194I (10%)" },
  },
  {
    re: /\b(commission|brokerage)\b/i,
    label: "Commission / Brokerage Service",
    tds: { section: "194H", ratePct: 2, label: "Sec 194H (2%)" },
  },
  {
    re: /\b(amc\b|annual\s*maintenance|repair\s*(?:&|and)?\s*maintenance|servicing\s*charges?|manpower|security\s*service|housekeeping|job\s*work|labour\s*charges?|fabrication\s*charges?|contractor\s*bill|civil\s*work)\b/i,
    label: "Contract / AMC / Maintenance Service",
    tds: { section: "194C", ratePct: 2, label: "Sec 194C (2%)" },
  },
  {
    re: /\b(software\s*(?:license|subscription|charges?)|saas\b|cloud\s*hosting|web\s*hosting|server\s*charges?|domain\s*renewal|aws\b|google\s*cloud|azure\b|internet\s*bill|broadband|telecom|telephone|mobile\s*bill|electricity\s*bill|power\s*bill|advertising|digital\s*marketing|insurance\s*premium|bank\s*charges?|processing\s*charges?|service\s*invoice|tax\s*invoice\s*for\s*services)\b/i,
    label: "IT / Utility / Operating Service",
  },
];

const GOODS_UNIT_RE = /\b(pcs|pieces|nos|numbers|kgs|kg|gms|mt|ltr|litres|box|boxes|carton|ctn|set|sets|mtr|metres|pairs|doz|gross|roll|bag|bundle)\b/i;

export function detectServiceBillFromContent(params: {
  text?: string;
  fileName?: string;
  items?: Array<{ description?: string; hsnCode?: string; unit?: string }>;
}): ServiceBillDetectionResult {
  const { text = "", fileName = "", items = [] } = params;
  const hay = `${fileName} ${text} ${items.map((i) => `${i.description || ""} ${i.hsnCode || ""}`).join(" ")}`;

  // 1. Strongest Indian GST signal: Chapter 99 SAC code (services)
  // Require explicit "SAC" label in free text so random invoice/order/PIN numbers (995xxx-999xxx) never false-trigger Service JV.
  const sacItem = items.find((i) => /^99\d{2,4}$/.test((i.hsnCode || "").replace(/\D/g, "")));
  const sacTextMatch = hay.match(/\bSAC(?:\s*(?:CODE|NO\.?))?\s*[:\-#]?\s*(99[5-9]\d{3}|99[5-9]\d)\b/i);
  const goodsHsnCount = items.filter((i) => {
    const c = (i.hsnCode || "").replace(/\D/g, "");
    return c.length >= 4 && !c.startsWith("99");
  }).length;
  const goodsUnitCount = items.filter((i) => GOODS_UNIT_RE.test(i.unit || "")).length;

  const kwMatch = SERVICE_KEYWORDS.find((k) => k.re.test(hay));

  if (sacItem || (sacTextMatch && goodsHsnCount === 0)) {
    const sacCode = (sacItem?.hsnCode || sacTextMatch?.[1] || "").replace(/\D/g, "");
    return {
      billKind: "SERVICE_BILL",
      recommendedVoucherType: "JOURNAL",
      recommendedSubType: "Service Bill JV",
      confidence: 96,
      reason: `SAC Code ${sacCode} (Chapter 99 Services)${kwMatch ? ` · ${kwMatch.label}` : ""} — pass Service JV (no stock impact)`,
      suggestedTds: kwMatch?.tds ?? null,
    };
  }

  const hasGoodsTable =
    /\bDescription\s+of\s+Goods\b/i.test(text) &&
    /\bHSN\/SAC\b/i.test(text) &&
    /\b(?!99)\d{6,8}\b/.test(text);

  if (kwMatch && goodsHsnCount === 0 && !hasGoodsTable && (goodsUnitCount === 0 || /\b(service\s*invoice|freight|cha\b|rent|consultancy|audit|legal|amc|software|saas|cloud|broadband|electricity|insurance|commission|brokerage)\b/i.test(hay))) {
    return {
      billKind: "SERVICE_BILL",
      recommendedVoucherType: "JOURNAL",
      recommendedSubType: "Service Bill JV",
      confidence: 86,
      reason: `${kwMatch.label} detected — recommended Service JV (no stock impact)`,
      suggestedTds: kwMatch.tds ?? null,
    };
  }

  return {
    billKind: "GOODS_BILL",
    recommendedVoucherType: "PURCHASE",
    recommendedSubType: "",
    confidence: goodsHsnCount > 0 ? 92 : 70,
    reason: goodsHsnCount > 0 ? "Goods HSN detected — standard stock Purchase Bill" : "Standard Purchase Bill",
    suggestedTds: null,
  };
}
