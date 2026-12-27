import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import { runUnifiedTaxPredict } from "@/lib/unified-ml-client";

interface TaxRule {
  regime: "TDS" | "TCS";
  section: string;
  ita2025Section: string;
  rate: number;
  missingPanRate: number;
  threshold: number;
  omitted?: boolean;
  keywords: string[];
  reason: string;
}

const TAX_RULES: TaxRule[] = [
  {
    regime: "TDS",
    section: "194J",
    ita2025Section: "Sec 393(1) Sl. 6(iii)",
    rate: 10,
    missingPanRate: 20,
    threshold: 50000,
    keywords: ["consulting", "software", "audit", "ca", "legal", "technical", "professional", "architect", "fee"],
    reason: "Professional / Technical services above Rs 50,000 p.a. attract Sec 194J / ITA 2025 Sec 393(1) Sl. 6(iii) (2% technical / 10% professional; threshold raised from Rs 30k w.e.f. 01-Apr-2025).",
  },
  {
    regime: "TDS",
    section: "194C",
    ita2025Section: "Sec 393(1) Sl. 6(i)",
    rate: 2,
    missingPanRate: 20,
    threshold: 30000,
    keywords: ["contractor", "freight", "transport", "labour", "maintenance", "printing", "advertising", "job work"],
    reason: "Contractual / GTA / Job Work (>Rs 30,000 single or >Rs 1,00,000 FY aggregate) attracts Sec 194C / ITA 2025 Sec 393(1) Sl. 6(i) (1% Ind/HUF, 2% Co/Firm).",
  },
  {
    regime: "TDS",
    section: "194I",
    ita2025Section: "Sec 393(1) Sl. 2(ii)",
    rate: 10,
    missingPanRate: 20,
    threshold: 50000,
    keywords: ["rent", "lease", "office", "warehouse", "godown", "building"],
    reason: "Land/Building rent exceeding Rs 50,000/month (changed from Rs 2.4L p.a. w.e.f. 01-Apr-2025) attracts Sec 194I(b) / ITA 2025 Sec 393(1) Sl. 2(ii) @ 10% (2% Plant & Machinery).",
  },
  {
    regime: "TDS",
    section: "194H",
    ita2025Section: "Sec 393(1) Sl. 1(ii)",
    rate: 2,
    missingPanRate: 20,
    threshold: 20000,
    keywords: ["commission", "brokerage", "agent"],
    reason: "Commission or brokerage above Rs 20,000 p.a. attracts Sec 194H / ITA 2025 Sec 393(1) Sl. 1(ii) @ 2% (reduced from 5% w.e.f. 01-Oct-2024; threshold raised from Rs 15k w.e.f. 01-Apr-2025).",
  },
  {
    regime: "TDS",
    section: "194A",
    ita2025Section: "Sec 393(1) Sl. 5",
    rate: 10,
    missingPanRate: 20,
    threshold: 10000,
    keywords: ["interest", "loan interest", "unsecured loan", "fd interest", "deposit interest"],
    reason: "Interest other than securities (>Rs 10,000 non-bank / >Rs 50,000 bank / >Rs 1L sr. citizen) attracts Sec 194A / ITA 2025 Sec 393(1) Sl. 5 @ 10%.",
  },
  {
    regime: "TDS",
    section: "194T",
    ita2025Section: "Sec 393(1) Partner",
    rate: 10,
    missingPanRate: 20,
    threshold: 20000,
    keywords: ["partner salary", "remuneration", "partner commission", "partner interest"],
    reason: "Firm payments to partners (salary/remuneration/commission/interest >Rs 20,000 p.a.) attract Sec 194T / ITA 2025 Sec 393(1) @ 10% w.e.f. 01-Apr-2025.",
  },
  {
    regime: "TDS",
    section: "194Q",
    ita2025Section: "Sec 393(1) Goods",
    rate: 0.1,
    missingPanRate: 5,
    threshold: 5000000,
    keywords: ["purchase", "goods", "raw material", "inventory", "stock"],
    reason: "Purchase of goods exceeding Rs 50L from resident seller attracts Sec 194Q / ITA 2025 Sec 393(1) @ 0.1% (No-PAN capped at 5% u/s 206AA / 397(2)).",
  },
  {
    regime: "TCS",
    section: "206C(1)",
    ita2025Section: "Sec 394",
    rate: 2,
    missingPanRate: 5,
    threshold: 0,
    keywords: ["scrap", "timber", "mineral", "coal", "tendu"],
    reason: "Sale of Scrap / specified goods attracts TCS u/s 206C(1) / ITA 2025 Sec 394 @ 2% w.e.f. 01-Apr-2026 (up from 1%).",
  },
  {
    regime: "TCS",
    section: "206C(1H)",
    ita2025Section: "Omitted w.e.f. 01-Apr-2025",
    rate: 0,
    missingPanRate: 0,
    threshold: 5000000,
    omitted: true,
    keywords: ["sales", "sale", "customer", "supply", "invoice", "motor vehicle"],
    reason: "Sec 206C(1H) TCS on sale of goods >Rs 50L was OMITTED w.e.f. 01-Apr-2025 (only buyer Sec 194Q TDS applies; check 206C(1F) 1% solely for motor vehicles >Rs 10L).",
  },
];

function matchesKeywordBoundary(haystack: string, kw: string): boolean {
  const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`\\b${escaped}\\b`, "i").test(haystack);
}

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
  const rawAmt = Number(body.amount ?? 0);
  const amount = Number.isFinite(rawAmt) && rawAmt >= 0 ? rawAmt : 0;
  const hasPan = body.hasPan !== false;

  const isSale = (body.voucherType ?? "").toUpperCase() === "SALES";

  const scored = TAX_RULES.filter((r) => (isSale ? r.regime === "TCS" : r.regime === "TDS"))
    .map((rule) => {
      const hits = rule.keywords.filter((kw) => matchesKeywordBoundary(text, kw)).length;
      const meetsThreshold = rule.threshold > 0 ? amount > rule.threshold : amount >= 0;
      const thresholdHit = meetsThreshold ? 1 : 0.35;
      const score = rule.omitted
        ? 0.05
        : Math.min(0.98, Number(((hits * 0.28 + 0.15) * thresholdHit).toFixed(2)));
      const effectiveRate =
        rule.omitted
          ? 0
          : !hasPan && rule.regime === "TDS"
            ? Math.max(rule.rate, rule.missingPanRate)
            : rule.rate;
      return {
        regime: rule.regime,
        section: rule.section,
        ita2025Section: rule.ita2025Section,
        rate: effectiveRate,
        panPenaltyApplied: !rule.omitted && !hasPan && rule.regime === "TDS",
        applicable: !rule.omitted && meetsThreshold && hits > 0,
        confidence: score,
        estimatedTax: Number(((amount * effectiveRate) / 100).toFixed(2)),
        reason:
          !rule.omitted && !hasPan && rule.regime === "TDS"
            ? `${rule.reason} Missing PAN triggers Sec 206AA / ITA 2025 Sec 397(2) @ ${rule.missingPanRate}% higher TDS.`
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
        aboveThreshold: rule && rule.threshold > 0 ? amount > rule.threshold : amount >= 0,
      };
    }),
  });

  const enriched = scored
    .map((c) => {
      const u = unified?.scores.find((s) => s.section === c.section);
      const fusedConfidence =
        c.rate === 0 && !c.applicable && c.confidence === 0.05
          ? 0.05
          : u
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
