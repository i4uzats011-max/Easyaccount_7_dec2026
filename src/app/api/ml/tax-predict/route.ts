import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import { runUnifiedTaxPredict } from "@/lib/unified-ml-client";

interface TaxRule {
  regime: "TDS" | "TCS";
  section: string;
  rate: number;
  threshold: number;
  keywords: string[];
  reason: string;
}

const TAX_RULES: TaxRule[] = [
  {
    regime: "TDS",
    section: "194J",
    rate: 10,
    threshold: 30000,
    keywords: ["consulting", "software", "audit", "ca", "legal", "technical", "professional", "architect", "fee"],
    reason: "Professional / Technical services above Rs 30,000 attract Sec 194J @ 10%.",
  },
  {
    regime: "TDS",
    section: "194C",
    rate: 2,
    threshold: 30000,
    keywords: ["contractor", "freight", "transport", "labour", "maintenance", "printing", "advertising", "job work"],
    reason: "Contractual / GTA / Job Work payments attract Sec 194C (1% Ind / 2% Co).",
  },
  {
    regime: "TDS",
    section: "194I",
    rate: 10,
    threshold: 240000,
    keywords: ["rent", "lease", "office", "warehouse", "godown", "building"],
    reason: "Land/Building rent above Rs 2,40,000 p.a. attracts Sec 194I(b) @ 10%.",
  },
  {
    regime: "TDS",
    section: "194H",
    rate: 5,
    threshold: 15000,
    keywords: ["commission", "brokerage", "agent"],
    reason: "Commission or brokerage above Rs 15,000 attracts Sec 194H @ 5%.",
  },
  {
    regime: "TDS",
    section: "194Q",
    rate: 0.1,
    threshold: 5000000,
    keywords: ["purchase", "goods", "raw material", "inventory", "stock"],
    reason: "Purchase of goods exceeding Rs 50L from resident seller attracts Sec 194Q @ 0.1%.",
  },
  {
    regime: "TCS",
    section: "206C(1)",
    rate: 1,
    threshold: 0,
    keywords: ["scrap", "timber", "mineral", "coal", "tendu"],
    reason: "Sale of Scrap / specified goods attracts TCS u/s 206C(1) @ 1%.",
  },
  {
    regime: "TCS",
    section: "206C(1H)",
    rate: 0.1,
    threshold: 5000000,
    keywords: ["sales", "sale", "customer", "supply", "invoice", "motor vehicle"],
    reason: "Receipt on sale of goods above Rs 50L (or luxury car > 10L u/s 206C(1F)) may attract TCS.",
  },
];

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    voucherType?: string;
    narration?: string;
    partyName?: string;
    amount?: number;
    hasPan?: boolean;
  };

  const text = `${body.voucherType ?? ""} ${body.narration ?? ""} ${body.partyName ?? ""}`.toLowerCase();
  const amount = Number(body.amount ?? 0);
  const hasPan = body.hasPan !== false;

  const isSale = (body.voucherType ?? "").toUpperCase() === "SALES";

  const scored = TAX_RULES.filter((r) => (isSale ? r.regime === "TCS" : r.regime === "TDS"))
    .map((rule) => {
      const hits = rule.keywords.filter((kw) => text.includes(kw)).length;
      const thresholdHit = amount >= rule.threshold ? 1 : 0.35;
      const score = Math.min(0.98, Number(((hits * 0.28 + 0.15) * thresholdHit).toFixed(2)));
      const effectiveRate = !hasPan && rule.regime === "TDS" ? Math.max(rule.rate, 20) : rule.rate;
      return {
        regime: rule.regime,
        section: rule.section,
        rate: effectiveRate,
        panPenaltyApplied: !hasPan && rule.regime === "TDS",
        applicable: amount >= rule.threshold && hits > 0,
        confidence: score,
        estimatedTax: Number(((amount * effectiveRate) / 100).toFixed(2)),
        reason: !hasPan && rule.regime === "TDS"
          ? `${rule.reason} Missing PAN triggers Sec 206AA @ 20% higher TDS.`
          : rule.reason,
      };
    })
    .sort((a, b) => b.confidence - a.confidence);

  const unified = await runUnifiedTaxPredict({
    text,
    amount,
    candidates: scored.map((c) => {
      const rule = TAX_RULES.find((r) => r.section === c.section);
      return {
        section: c.section,
        corpus: `${c.section} ${(rule?.keywords || []).join(" ")} ${c.reason}`,
        ruleConfidence: c.confidence,
        aboveThreshold: amount >= (rule?.threshold ?? 0),
      };
    }),
  });

  const enriched = scored
    .map((c) => {
      const u = unified?.scores.find((s) => s.section === c.section);
      const fusedConfidence = u
        ? Number(Math.min(0.99, c.confidence * 0.5 + u.pytorchProbability * 0.3 + u.sklearnSimilarity * 0.2).toFixed(4))
        : c.confidence;
      return {
        ...c,
        confidence: fusedConfidence,
        ruleConfidence: c.confidence,
        sklearnSimilarity: u?.sklearnSimilarity ?? null,
        pytorchProbability: u?.pytorchProbability ?? null,
        tensorflowNormalizedScore: u?.tensorflowNormalizedScore ?? null,
      };
    })
    .sort((a, b) => b.confidence - a.confidence);

  return NextResponse.json({
    topPrediction: enriched[0] ?? null,
    candidates: enriched,
    unifiedMlFrameworks: unified?.frameworks ?? null,
  });
}
