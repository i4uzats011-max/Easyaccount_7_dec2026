import { and, desc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import {
  chartOfAccounts,
  db,
  entities,
  journalLines,
  partyProfiles,
  tdsChallans,
  vouchers,
} from "@/db";
import { extractPanFromGstin } from "@/lib/gstin-utils";

export interface TdsSectionRule {
  section: string;
  label: string;
  singleThreshold: number;
  annualThreshold: number;
  rateInd: number;
  rateOther: number;
  keywords: RegExp;
}

const BEHAVIOR_TDS_RULES: TdsSectionRule[] = [
  {
    section: "194C",
    label: "Contractor / Freight / Logistics / Job Work",
    singleThreshold: 30000,
    annualThreshold: 100000,
    rateInd: 1,
    rateOther: 2,
    keywords: /\b(freight|logistics|transport|cargo|courier|clearing|forwarding|cha\b|shipping|handling|labour|labor|contractor|packing|security|housekeeping|printing|fabricat|job\s*work|cartage|detention|demurrage|container)/i,
  },
  {
    section: "194J(ba)",
    label: "Director Sitting / Remuneration Fee (No Threshold)",
    singleThreshold: 0,
    annualThreshold: 0,
    rateInd: 10,
    rateOther: 10,
    keywords: /\b(director(?:'s)?\s*(?:sitting\s*)?fee|sitting\s*fee|independent\s*director)\b/i,
  },
  {
    section: "194T",
    label: "Partner Salary / Remuneration / Interest / Commission",
    singleThreshold: 0,
    annualThreshold: 20000,
    rateInd: 10,
    rateOther: 10,
    keywords: /\b(partner(?:'s)?\s*(?:salary|remuneration|bonus|commission|interest)|interest\s*on\s*partner(?:'s)?\s*capital)\b/i,
  },
  {
    section: "194J(b)",
    label: "Professional / Audit / Legal / Tech Fees",
    singleThreshold: 0,
    annualThreshold: 50000,
    rateInd: 10,
    rateOther: 10,
    keywords: /\b(professional|consultan|audit|chartered|advocate|legal|accounting|retainership|architect|software|it\s*service|digital|marketing|design\s*fee|fee\b)/i,
  },
  {
    section: "194I(b)",
    label: "Rent (Land / Building / Warehouse / Godown)",
    singleThreshold: 50000,
    annualThreshold: 600000,
    rateInd: 10,
    rateOther: 10,
    keywords: /\b(rent|lease|warehouse|godown|office\s*rent|storage\s*charge|premise)/i,
  },
  {
    section: "194H",
    label: "Commission / Brokerage",
    singleThreshold: 0,
    annualThreshold: 20000,
    rateInd: 2,
    rateOther: 2,
    keywords: /\b(commission|brokerage|incentive|agent\s*fee|referral)/i,
  },
  {
    section: "194A",
    label: "Interest (Non-Bank / Unsecured Loan)",
    singleThreshold: 0,
    annualThreshold: 10000,
    rateInd: 10,
    rateOther: 10,
    keywords: /\b(interest\s*on\s*loan|unsecured\s*loan\s*int|interest\s*paid|interest\s*exp)/i,
  },
  {
    section: "194Q",
    label: "Purchase of Goods > ₹50L (Domestic)",
    singleThreshold: 0,
    annualThreshold: 5000000,
    rateInd: 0.1,
    rateOther: 0.1,
    keywords: /\b(purchase|goods|trading|raw\s*material)/i,
  },
];

export interface TdsBehaviorVendorAlert {
  vendorKey: string;
  vendorName: string;
  entityName: string;
  entityId: string;
  pan: string;
  panMissing: boolean;
  inferredSection: string;
  sectionLabel: string;
  confidencePct: number;
  vouchersCount: number;
  fySpend: number;
  priorTdsDeducted: number;
  expectedTds: number;
  shortfallTds: number;
  disallowance30Pct: number;
  riskScore: number;
  severity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
  reason: string;
  recommendation: string;
  sampleVoucherId: string;
  sampleVoucherNo: string;
  samplePostingDate: string;
}

export interface TdsBehaviorAnalysis {
  modelKey: string;
  modelVersion: string;
  tenantId: string;
  fyLabel: string;
  periodFrom: string;
  periodTo: string;
  generatedAt: string;
  entitiesAnalyzed: number;
  vouchersAnalyzed: number;
  vendorsAnalyzed: number;
  complianceScore: number;
  riskBand: "EXCELLENT" | "MODERATE_RISK" | "HIGH_RISK" | "CRITICAL_ACTION";
  summary: {
    totalTdsLedgerPayable: number;
    totalChallansDeposited: number;
    undepositedTdsGap: number;
    totalTdsBookedOnVouchers: number;
    estimatedMissedTds: number;
    missingPanVendors: number;
    sec40aiaExposure: number;
    monthlyInterestRisk201_1A: number;
  };
  sectionBreakdown: Array<{
    section: string;
    label: string;
    flaggedVendors: number;
    spendTotal: number;
    expectedTds: number;
    deductedTds: number;
    shortfallTds: number;
  }>;
  behavioralPatterns: string[];
  alerts: TdsBehaviorVendorAlert[];
}

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

function resolveFyDates(fy?: string): { fyLabel: string; from: string; to: string } {
  const clean = (fy || "").trim();
  const m = /^(\d{4})-(\d{2})$/.exec(clean);
  if (m) {
    const startY = Number(m[1]);
    return { fyLabel: `FY ${startY}-${m[2]}`, from: `${startY}-04-01`, to: `${startY + 1}-03-31` };
  }
  const istNow = new Date(Date.now() + 330 * 60_000);
  const startY = istNow.getUTCMonth() >= 3 ? istNow.getUTCFullYear() : istNow.getUTCFullYear() - 1;
  return {
    fyLabel: `FY ${startY}-${String(startY + 1).slice(2)}`,
    from: `${startY}-04-01`,
    to: `${startY + 1}-03-31`,
  };
}

function isCompanyPan(pan: string): boolean {
  return pan.length === 10 && pan[3] !== "P" && pan[3] !== "H";
}

function getDateAwareRule(rule: TdsSectionRule, fyFrom: string): TdsSectionRule {
  // Finance Act 2025 raised 194J (30k->50k), 194H (15k->20k), and 194I(b) (2.4L->6L) w.e.f. 2025-04-01;
  // Finance (No. 2) Act 2024 cut 194H rate (5%->2%) w.e.f. 2024-10-01.
  if (fyFrom < "2025-04-01") {
    if (rule.section === "194J(b)") return { ...rule, annualThreshold: 30000 };
    if (rule.section === "194H") {
      return {
        ...rule,
        annualThreshold: 15000,
        rateInd: fyFrom < "2024-10-01" ? 5 : 2,
        rateOther: fyFrom < "2024-10-01" ? 5 : 2,
      };
    }
    if (rule.section === "194I(b)") return { ...rule, singleThreshold: 0, annualThreshold: 240000 };
    if (rule.section === "194A") return { ...rule, annualThreshold: 5000 };
  }
  return rule;
}

function detectSectionFromBehavior(params: {
  vendorName: string;
  ledgerNames: string[];
  narrations: string[];
  hadPriorTds: boolean;
  isImport: boolean;
  hasPurchaseVoucher: boolean;
  fySpend: number;
  fyFrom: string;
}): { rule: TdsSectionRule; confidencePct: number; matchedHint: string } | null {
  if (params.isImport) return null; // Import of goods uses customs/BOE, not 194Q
  const text = `${params.vendorName} ${params.ledgerNames.join(" ")} ${params.narrations.join(" ")}`;
  for (const rule of BEHAVIOR_TDS_RULES) {
    if (rule.section === "194Q") continue; // Check 194Q last as fallback for >₹50L domestic purchases
    if (rule.section === "194T" && params.fyFrom < "2025-04-01") continue; // Sec 194T effective 1 Apr 2025
    const match = rule.keywords.exec(text);
    if (match) {
      const confidence = params.hadPriorTds ? 95 : match[0].length > 5 ? 82 : 70;
      return { rule: getDateAwareRule(rule, params.fyFrom), confidencePct: confidence, matchedHint: match[0] };
    }
  }
  // Check 194Q purely for domestic goods purchase > ₹50L (never trigger on Journal-only parties)
  if (params.hasPurchaseVoucher && params.fySpend > 5000000) {
    const qRule = BEHAVIOR_TDS_RULES.find((r) => r.section === "194Q")!;
    return { rule: qRule, confidencePct: params.hadPriorTds ? 90 : 76, matchedHint: "domestic_goods_gt_50L" };
  }
  // If user previously deducted TDS on this vendor, treat as behavioural pattern even without keyword
  if (params.hadPriorTds) {
    const cRule = BEHAVIOR_TDS_RULES.find((r) => r.section === "194C")!;
    return { rule: cRule, confidencePct: 88, matchedHint: "prior_tds_history" };
  }
  return null;
}

export async function runTdsBehaviorAiAnalysis(params: {
  tenantId: string;
  entityId?: string | null;
  fy?: string;
}): Promise<TdsBehaviorAnalysis> {
  const { fyLabel, from, to } = resolveFyDates(params.fy);
  const scopeAll = !params.entityId || params.entityId === "ALL";

  const entRows = await db
    .select({ id: entities.id, name: entities.name, tan_number: entities.tan_number })
    .from(entities)
    .where(
      scopeAll
        ? eq(entities.tenant_id, params.tenantId)
        : and(eq(entities.tenant_id, params.tenantId), eq(entities.id, params.entityId!))
    );
  const entIds = entRows.map((e) => e.id);
  const entNameById = new Map(entRows.map((e) => [e.id, e.name]));

  if (entIds.length === 0) {
    return {
      modelKey: "tds_behavior_ai_v1",
      modelVersion: "1.0.0",
      tenantId: params.tenantId,
      fyLabel,
      periodFrom: from,
      periodTo: to,
      generatedAt: new Date().toISOString(),
      entitiesAnalyzed: 0,
      vouchersAnalyzed: 0,
      vendorsAnalyzed: 0,
      complianceScore: 100,
      riskBand: "EXCELLENT",
      summary: {
        totalTdsLedgerPayable: 0,
        totalChallansDeposited: 0,
        undepositedTdsGap: 0,
        totalTdsBookedOnVouchers: 0,
        estimatedMissedTds: 0,
        missingPanVendors: 0,
        sec40aiaExposure: 0,
        monthlyInterestRisk201_1A: 0,
      },
      sectionBreakdown: [],
      behavioralPatterns: ["No entities found for the selected scope."],
      alerts: [],
    };
  }

  const [vchRows, accRows, partyRows, challanRows] = await Promise.all([
    db
      .select({
        id: vouchers.id,
        entity_id: vouchers.entity_id,
        voucher_number: vouchers.voucher_number,
        voucher_type: vouchers.voucher_type,
        posting_date: vouchers.posting_date,
        party_name: vouchers.party_name,
        party_gstin: vouchers.party_gstin,
        narration: vouchers.narration,
        taxable_amount: vouchers.taxable_amount,
        total_amount: vouchers.total_amount,
        tds_amount: vouchers.tds_amount,
        is_import: vouchers.is_import,
        currency_code: vouchers.currency_code,
        status: vouchers.status,
      })
      .from(vouchers)
      .where(
        and(
          eq(vouchers.tenant_id, params.tenantId),
          inArray(vouchers.entity_id, entIds),
          inArray(vouchers.voucher_type, ["PURCHASE", "EXPENSE", "JOURNAL", "PAYMENT"]),
          eq(vouchers.status, "POSTED"),
          gte(vouchers.posting_date, from),
          lte(vouchers.posting_date, to)
        )
      )
      .orderBy(desc(vouchers.posting_date)),
    db
      .select({ id: chartOfAccounts.id, entity_id: chartOfAccounts.entity_id, name: chartOfAccounts.name })
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.tenant_id, params.tenantId), inArray(chartOfAccounts.entity_id, entIds))),
    db
      .select({
        entity_id: partyProfiles.entity_id,
        name: partyProfiles.name,
        pan: partyProfiles.pan,
        gstin: partyProfiles.gstin,
      })
      .from(partyProfiles)
      .where(
        and(
          eq(partyProfiles.tenant_id, params.tenantId),
          or(inArray(partyProfiles.entity_id, entIds), isNull(partyProfiles.entity_id))
        )
      ),
    db
      .select({ entity_id: tdsChallans.entity_id, tds_amount: tdsChallans.tds_amount, status: tdsChallans.status })
      .from(tdsChallans)
      .where(and(eq(tdsChallans.tenant_id, params.tenantId), inArray(tdsChallans.entity_id, entIds))),
  ]);

  const tdsAccountIds = accRows
    .filter((a) => /\btds\b/i.test(a.name) && !/receiv|rece\.|tds\s*rec|ay\s*\d{2}/i.test(a.name))
    .map((a) => a.id);

  // Pull TDS payable ledger credits/debits and expense ledger names strictly for scoped TDS accounts + vendor vouchers
  let totalTdsLedgerPayable = 0;
  const tdsJournalByVoucher = new Map<string, number>();
  if (tdsAccountIds.length > 0) {
    const tdsJLines = await db
      .select({
        voucher_id: journalLines.voucher_id,
        debit: journalLines.debit,
        credit: journalLines.credit,
      })
      .from(journalLines)
      .innerJoin(vouchers, eq(journalLines.voucher_id, vouchers.id))
      .where(
        and(
          eq(journalLines.tenant_id, params.tenantId),
          inArray(journalLines.entity_id, entIds),
          inArray(journalLines.account_id, tdsAccountIds),
          eq(vouchers.status, "POSTED"),
          gte(vouchers.posting_date, from),
          lte(vouchers.posting_date, to)
        )
      );
    for (const jl of tdsJLines) {
      const netCr = Number(jl.credit || 0) - Number(jl.debit || 0);
      totalTdsLedgerPayable += netCr;
      if (netCr > 0) {
        tdsJournalByVoucher.set(jl.voucher_id, (tdsJournalByVoucher.get(jl.voucher_id) ?? 0) + netCr);
      }
    }
  }
  totalTdsLedgerPayable = round2(Math.max(0, totalTdsLedgerPayable));
  const totalChallansDeposited = round2(
    challanRows
      .filter((c) => c.status === "PAID")
      .reduce((s, c) => s + Number(c.tds_amount || 0), 0)
  );

  const partyPanMap = new Map<string, string>();
  const sharedPartyPanMap = new Map<string, string>();
  for (const p of partyRows) {
    const resolved = (p.pan || "").trim().toUpperCase() || extractPanFromGstin(p.gstin || "");
    if (!resolved) continue;
    if (p.entity_id) partyPanMap.set(`${p.entity_id}::${p.name.trim().toLowerCase()}`, resolved);
    else sharedPartyPanMap.set(p.name.trim().toLowerCase(), resolved);
  }

  interface VendorAgg {
    vendorKey: string;
    entityId: string;
    vendorName: string;
    pan: string;
    vouchersCount: number;
    fySpend: number;
    maxSingleBill: number;
    tdsDeducted: number;
    isImport: boolean;
    hasPurchaseVoucher: boolean;
    narrations: string[];
    ledgerNames: string[];
    sampleVoucherId: string;
    sampleVoucherNo: string;
    samplePostingDate: string;
  }

  const vendorMap = new Map<string, VendorAgg>();
  let totalTdsBookedOnVouchers = 0;

  for (const v of vchRows) {
    if (v.voucher_type !== "PURCHASE" && v.voucher_type !== "EXPENSE" && v.voucher_type !== "JOURNAL") continue;
    const pName = (v.party_name || "").trim();
    if (!pName) continue;
    const vKey = `${v.entity_id}::${pName.toLowerCase()}`;
    const spend =
      Number(v.taxable_amount || 0) > 0 ? Number(v.taxable_amount || 0) : Number(v.total_amount || 0);
    if (spend <= 0) continue;

    const vTds = Math.max(Number(v.tds_amount || 0), tdsJournalByVoucher.get(v.id) ?? 0);
    totalTdsBookedOnVouchers += vTds;

    const isImp = Boolean(v.is_import) || ((v.currency_code || "INR").toUpperCase() !== "INR");
    // Skip import/forex vouchers from domestic 194* spend so a single USD/BOE bill
    // from a domestic CHA/logistics vendor does not blind TDS checks on INR bills.
    if (isImp) continue;

    const panLookup =
      partyPanMap.get(vKey) ||
      sharedPartyPanMap.get(pName.toLowerCase()) ||
      extractPanFromGstin(v.party_gstin || "");
    const existing = vendorMap.get(vKey);
    if (!existing) {
      vendorMap.set(vKey, {
        vendorKey: vKey,
        entityId: v.entity_id,
        vendorName: pName,
        pan: panLookup,
        vouchersCount: 1,
        fySpend: spend,
        maxSingleBill: spend,
        tdsDeducted: vTds,
        isImport: false,
        hasPurchaseVoucher: v.voucher_type === "PURCHASE",
        narrations: v.narration ? [v.narration.slice(0, 120)] : [],
        ledgerNames: [],
        sampleVoucherId: v.id,
        sampleVoucherNo: v.voucher_number,
        samplePostingDate: v.posting_date,
      });
    } else {
      existing.vouchersCount++;
      existing.fySpend += spend;
      if (spend > existing.maxSingleBill) {
        existing.maxSingleBill = spend;
        existing.sampleVoucherId = v.id;
        existing.sampleVoucherNo = v.voucher_number;
        existing.samplePostingDate = v.posting_date;
      }
      existing.tdsDeducted += vTds;
      if (v.voucher_type === "PURCHASE") existing.hasPurchaseVoucher = true;
      if (!existing.pan && panLookup) existing.pan = panLookup;
      if (v.narration && existing.narrations.length < 5) existing.narrations.push(v.narration.slice(0, 120));
    }
  }

  const alerts: TdsBehaviorVendorAlert[] = [];
  const secStats = new Map<string, { label: string; flaggedVendors: number; spendTotal: number; expectedTds: number; deductedTds: number; shortfallTds: number }>();

  let missingPanVendors = 0;
  let estimatedMissedTds = 0;
  let sec40aiaExposure = 0;
  let consistentDeductors = 0;

  for (const va of vendorMap.values()) {
    const detected = detectSectionFromBehavior({
      vendorName: va.vendorName,
      ledgerNames: va.ledgerNames,
      narrations: va.narrations,
      hadPriorTds: va.tdsDeducted > 0,
      isImport: va.isImport,
      hasPurchaseVoucher: va.hasPurchaseVoucher,
      fySpend: va.fySpend,
      fyFrom: from,
    });
    if (!detected) continue;

    const { rule, confidencePct } = detected;
    const breached =
      (rule.singleThreshold > 0 && va.maxSingleBill > rule.singleThreshold) ||
      va.fySpend > rule.annualThreshold;
    if (!breached && va.tdsDeducted === 0) continue;

    const panMissing = !va.pan || va.pan.length !== 10;
    const baseRate = isCompanyPan(va.pan) ? rule.rateOther : rule.rateInd;
    // Sec 206AA: Missing PAN attracts 20% higher TDS (except 5% for 194Q)
    const effectiveRate = panMissing ? (rule.section === "194Q" ? 5 : Math.max(20, baseRate)) : baseRate;
    const taxableBase = rule.section === "194Q" ? Math.max(0, va.fySpend - 5000000) : va.fySpend;
    const expectedTds = round2((taxableBase * effectiveRate) / 100);
    const shortfall = round2(Math.max(0, expectedTds - va.tdsDeducted));

    if (shortfall <= 100 && !panMissing) {
      consistentDeductors++;
      continue;
    }

    const disallowance = shortfall > 100 ? round2(va.fySpend * 0.3) : 0;
    if (panMissing && shortfall > 100) missingPanVendors++;
    estimatedMissedTds += shortfall;
    sec40aiaExposure += disallowance;

    const riskScore = Math.min(
      100,
      Math.round(
        (shortfall > 100 ? 45 : 15) +
          (panMissing ? 25 : 0) +
          (va.tdsDeducted > 0 && shortfall > 500 ? 15 : 0) +
          Math.min(15, Math.floor(va.fySpend / 500000))
      )
    );
    const severity: TdsBehaviorVendorAlert["severity"] =
      riskScore >= 80 ? "CRITICAL" : riskScore >= 60 ? "HIGH" : riskScore >= 35 ? "MEDIUM" : "LOW";

    const st = secStats.get(rule.section) ?? {
      label: rule.label,
      flaggedVendors: 0,
      spendTotal: 0,
      expectedTds: 0,
      deductedTds: 0,
      shortfallTds: 0,
    };
    st.flaggedVendors++;
    st.spendTotal = round2(st.spendTotal + va.fySpend);
    st.expectedTds = round2(st.expectedTds + expectedTds);
    st.deductedTds = round2(st.deductedTds + va.tdsDeducted);
    st.shortfallTds = round2(st.shortfallTds + shortfall);
    secStats.set(rule.section, st);

    const reason = panMissing
      ? `Sec ${rule.section} threshold crossed (₹${va.fySpend.toLocaleString("en-IN")}) with MISSING PAN — Sec 206AA ${effectiveRate}% higher TDS applies.`
      : va.tdsDeducted > 0
        ? `Behavioral drift: TDS ₹${round2(va.tdsDeducted).toLocaleString("en-IN")} deducted earlier, but expected ₹${expectedTds.toLocaleString("en-IN")} @ ${effectiveRate}% on FY spend.`
        : `Threshold crossed (₹${va.fySpend.toLocaleString("en-IN")} across ${va.vouchersCount} bills) with ₹0 TDS deducted under Sec ${rule.section}.`;

    alerts.push({
      vendorKey: va.vendorKey,
      vendorName: va.vendorName,
      entityName: entNameById.get(va.entityId) || "Entity",
      entityId: va.entityId,
      pan: va.pan || "",
      panMissing,
      inferredSection: rule.section,
      sectionLabel: rule.label,
      confidencePct,
      vouchersCount: va.vouchersCount,
      fySpend: round2(va.fySpend),
      priorTdsDeducted: round2(va.tdsDeducted),
      expectedTds,
      shortfallTds: shortfall,
      disallowance30Pct: disallowance,
      riskScore,
      severity,
      reason,
      recommendation: panMissing
        ? `Collect valid PAN in Party Master immediately (avoids ${effectiveRate}% Sec 206AA rate) and pass TDS journal for ₹${shortfall.toLocaleString("en-IN")}.`
        : `Review bill ${va.sampleVoucherNo} and deduct/provision ₹${shortfall.toLocaleString("en-IN")} under Sec ${rule.section} before filing 26Q (prevents ₹${disallowance.toLocaleString("en-IN")} Sec 40(a)(ia) disallowance).`,
      sampleVoucherId: va.sampleVoucherId,
      sampleVoucherNo: va.sampleVoucherNo,
      samplePostingDate: va.samplePostingDate,
    });
  }

  alerts.sort((a, b) => b.riskScore - a.riskScore || b.shortfallTds - a.shortfallTds);

  const undepositedTdsGap = round2(Math.max(0, totalTdsLedgerPayable - totalChallansDeposited));
  const monthlyInterestRisk201_1A = round2((undepositedTdsGap + estimatedMissedTds) * 0.015);

  const penalty = Math.min(
    80,
    (undepositedTdsGap > 1000 ? 18 : 0) +
      Math.min(32, alerts.filter((a) => a.severity === "CRITICAL" || a.severity === "HIGH").length * 5) +
      Math.min(18, missingPanVendors * 4) +
      (estimatedMissedTds > 50000 ? 12 : estimatedMissedTds > 5000 ? 6 : 0)
  );
  const complianceScore = Math.max(12, Math.min(100, 100 - penalty));
  const riskBand: TdsBehaviorAnalysis["riskBand"] =
    complianceScore >= 85
      ? "EXCELLENT"
      : complianceScore >= 65
        ? "MODERATE_RISK"
        : complianceScore >= 40
          ? "HIGH_RISK"
          : "CRITICAL_ACTION";

  const behavioralPatterns: string[] = [];
  if (undepositedTdsGap > 0) {
    behavioralPatterns.push(
      `Challan Gap Detected: TDS payable ledgers show ₹${undepositedTdsGap.toLocaleString("en-IN")} net balance vs ₹${totalChallansDeposited.toLocaleString("en-IN")} logged Challan 281 deposits (1.5%/mo Sec 201(1A) risk).`
    );
  }
  if (missingPanVendors > 0) {
    behavioralPatterns.push(
      `Sec 206AA Exposure: ${missingPanVendors} threshold-crossing vendors lack a 10-character PAN, triggering higher TDS rate (20% standard / 5% u/s 194Q).`
    );
  }
  if (consistentDeductors > 0) {
    behavioralPatterns.push(
      `Consistent Habit: ${consistentDeductors} recurring vendor(s) show timely & accurate TDS deduction across ${fyLabel}.`
    );
  }
  if (alerts.length === 0) {
    behavioralPatterns.push(
      `No missed TDS threshold breaches detected across ${vendorMap.size} domestic vendors in ${fyLabel}.`
    );
  } else {
    const topSec = Array.from(secStats.entries()).sort((a, b) => b[1].shortfallTds - a[1].shortfallTds)[0];
    if (topSec) {
      behavioralPatterns.push(
        `Dominant Risk Cluster: Section ${topSec[0]} (${topSec[1].label}) accounts for ₹${topSec[1].shortfallTds.toLocaleString("en-IN")} estimated shortfall across ${topSec[1].flaggedVendors} vendor(s).`
      );
    }
  }

  return {
    modelKey: "tds_behavior_ai_v1",
    modelVersion: "1.0.0",
    tenantId: params.tenantId,
    fyLabel,
    periodFrom: from,
    periodTo: to,
    generatedAt: new Date().toISOString(),
    entitiesAnalyzed: entIds.length,
    vouchersAnalyzed: vchRows.length,
    vendorsAnalyzed: vendorMap.size,
    complianceScore,
    riskBand,
    summary: {
      totalTdsLedgerPayable,
      totalChallansDeposited,
      undepositedTdsGap,
      totalTdsBookedOnVouchers: round2(totalTdsBookedOnVouchers),
      estimatedMissedTds: round2(estimatedMissedTds),
      missingPanVendors,
      sec40aiaExposure: round2(sec40aiaExposure),
      monthlyInterestRisk201_1A,
    },
    sectionBreakdown: Array.from(secStats.entries()).map(([section, s]) => ({
      section,
      ...s,
    })),
    behavioralPatterns,
    alerts: alerts.slice(0, 60),
  };
}
