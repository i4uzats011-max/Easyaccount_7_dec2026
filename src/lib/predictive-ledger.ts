import type { GlAccount, Voucher } from "@/db/schema";

export interface HistoricalJournalLineLite {
  id?: string;
  account_id?: string | null;
  voucher_id: string;
  debit: string;
  credit: string;
  item_description?: string | null;
  description?: string | null;
}

export interface LedgerPrediction {
  accountId: string;
  accountName: string;
  glCode: string;
  accountGroup: string;
  preferredSide: "Dr" | "Cr";
  confidence: number;
  reason: string;
  source: "HISTORY" | "DOMAIN_RULE" | "HYBRID";
}

export interface JournalPairPrediction {
  debitAccountId: string;
  debitAccountName: string;
  creditAccountId: string;
  creditAccountName: string;
  confidence: number;
  reason: string;
}

export interface RealTimeAutomationSnapshot {
  gstSupplyMode: "INTRA_STATE_CGST_SGST" | "INTER_STATE_IGST" | "IMPORT_BOE_IGST" | "NON_GST_OR_EXEMPT";
  ewayBillRequired: boolean;
  ewayReason: string;
  tdsSuggestion: { section: string; ratePct: number; reason: string } | null;
  complianceAlerts: Array<{ code: string; severity: "info" | "warn" | "block"; message: string }>;
  predictions: LedgerPrediction[];
  recommendedPair: JournalPairPrediction | null;
}

const DOMAIN_LEDGER_RULES: Array<{
  keywords: RegExp;
  accountMatchers: RegExp;
  preferredGroup: GlAccount["account_group"][];
  sideByVoucher?: Partial<Record<string, "Dr" | "Cr">>;
  label: string;
  tdsSection?: string;
  tdsRatePct?: number;
}> = [
  {
    keywords: /\b(freight|transport|lorry|cha|clearing|customs|cfs|do charges|thc|handling|shipping|forwarding|courier)\b/i,
    accountMatchers: /freight|customs|clearing|cha|shipping|transport|forwarding|direct expense|courier/i,
    preferredGroup: ["EXPENSE"],
    sideByVoucher: { PURCHASE: "Dr", JOURNAL: "Dr", SALES: "Cr" },
    label: "Logistics / Freight / Customs CHA Rule",
    tdsSection: "194C",
    tdsRatePct: 2,
  },
  {
    keywords: /\b(audit|legal|advocate|consult|professional|ca fee|architect|technical|retainership)\b/i,
    accountMatchers: /professional|legal|audit|consult|fees/i,
    preferredGroup: ["EXPENSE"],
    sideByVoucher: { PURCHASE: "Dr", JOURNAL: "Dr" },
    label: "Professional / Audit Fees Rule (Sec 194J)",
    tdsSection: "194J",
    tdsRatePct: 10,
  },
  {
    keywords: /\b(rent|lease|godown rent|warehouse rent|office rent)\b/i,
    accountMatchers: /rent|lease/i,
    preferredGroup: ["EXPENSE"],
    sideByVoucher: { PURCHASE: "Dr", JOURNAL: "Dr" },
    label: "Rent & Lease Expense Rule (Sec 194I)",
    tdsSection: "194I",
    tdsRatePct: 10,
  },
  {
    keywords: /\b(bank charge|bank fee|neft|rtgs|swift|forex charge|processing fee|lc charge)\b/i,
    accountMatchers: /bank charge|bank fee|finance cost|commission/i,
    preferredGroup: ["EXPENSE"],
    sideByVoucher: { JOURNAL: "Dr", PURCHASE: "Dr" },
    label: "Banking & Forex Fee Rule",
  },
  {
    keywords: /\b(interest|emi|loan interest|od interest|cc interest)\b/i,
    accountMatchers: /interest|finance/i,
    preferredGroup: ["EXPENSE", "REVENUE"],
    sideByVoucher: { JOURNAL: "Dr", PURCHASE: "Dr" },
    label: "Interest Accrual / Loan Rule (Sec 194A)",
    tdsSection: "194A",
    tdsRatePct: 10,
  },
  {
    keywords: /\b(?:gst|i\s*gst|c\s*gst|s\s*gst|ut\s*gst|u\s*tgst|rcm|itc reversal|gst journal)\b/i,
    accountMatchers: /gst|igst|cgst|sgst|input tax|output tax|duties/i,
    preferredGroup: ["ASSET", "LIABILITY", "EXPENSE"],
    sideByVoucher: { JOURNAL: "Dr" },
    label: "GST Adjustment / ITC Rule",
  },
  {
    keywords: /\b(tds|26q|27q|194c|194j|194a|194q|194h)\b/i,
    accountMatchers: /tds|tax payable|duties/i,
    preferredGroup: ["LIABILITY"],
    sideByVoucher: { JOURNAL: "Cr" },
    label: "TDS Liability Rule",
  },
  {
    keywords: /\b(salary|wages|payroll|bonus|stipend|epf|esic)\b/i,
    accountMatchers: /salary|wages|payroll|staff|epf|esi/i,
    preferredGroup: ["EXPENSE", "LIABILITY"],
    sideByVoucher: { JOURNAL: "Dr" },
    label: "Payroll / Staff Welfare Rule",
  },
  {
    keywords: /\b(repair|maintenance|amc|service)\b/i,
    accountMatchers: /repair|maintenance|amc/i,
    preferredGroup: ["EXPENSE"],
    sideByVoucher: { PURCHASE: "Dr", JOURNAL: "Dr" },
    label: "Repairs & Maintenance Rule",
  },
  {
    keywords: /\b(commission|brokerage)\b/i,
    accountMatchers: /commission|brokerage/i,
    preferredGroup: ["EXPENSE", "REVENUE"],
    sideByVoucher: { PURCHASE: "Dr", JOURNAL: "Dr" },
    label: "Commission / Brokerage Rule (Sec 194H)",
    tdsSection: "194H",
    tdsRatePct: 2,
  },
  {
    keywords: /\b(director(?:'s)?\s*(?:sitting\s*)?fee|sitting\s*fee|independent\s*director)\b/i,
    accountMatchers: /director|sitting|remuneration|professional|fees/i,
    preferredGroup: ["EXPENSE"],
    sideByVoucher: { PURCHASE: "Dr", JOURNAL: "Dr" },
    label: "Director Sitting / Remuneration Fee (Sec 194J(1)(ba))",
    tdsSection: "194J(ba)",
    tdsRatePct: 10,
  },
  {
    keywords: /\b(partner(?:'s)?\s*(?:salary|remuneration|bonus|commission|interest)|interest\s*on\s*partner(?:'s)?\s*capital)\b/i,
    accountMatchers: /partner|remuneration|interest|salary/i,
    preferredGroup: ["EXPENSE"],
    sideByVoucher: { JOURNAL: "Dr", PURCHASE: "Dr" },
    label: "Partner Remuneration / Interest Rule (Sec 194T)",
    tdsSection: "194T",
    tdsRatePct: 10,
  },
  {
    keywords: /\b(depreciation|amortization|wdv)\b/i,
    accountMatchers: /depreciation|amort/i,
    preferredGroup: ["EXPENSE"],
    sideByVoucher: { JOURNAL: "Dr" },
    label: "Ind AS 16 / WDV Depreciation Rule",
  },
  {
    keywords: /\b(electricity|power|water|utility|internet|telephone|broadband)\b/i,
    accountMatchers: /electric|power|utility|internet|telephone|conveyance/i,
    preferredGroup: ["EXPENSE"],
    sideByVoucher: { PURCHASE: "Dr", JOURNAL: "Dr" },
    label: "Utilities & Telecom Rule",
  },
];

const GENERIC_PARTY_STOPWORDS = new Set([
  "private",
  "limited",
  "pvt",
  "ltd",
  "india",
  "indian",
  "international",
  "company",
  "llp",
  "inc",
  "corp",
  "corporation",
  "enterprises",
  "enterprise",
  "trading",
  "traders",
  "industries",
  "services",
  "solutions",
  "global",
  "group",
  "and",
  "the",
  "of",
  "co",
  "mr",
  "ms",
  "dr",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !GENERIC_PARTY_STOPWORDS.has(w));
}

function isTaxOrCashControlAccount(acc: GlAccount): boolean {
  return /\b(?:(?:i|c|s)\s*gst|ut\s*gst|u\s*tgst|cess|tds|tcs|round\s*off)(?:\b|\d|%)/i.test(acc.name);
}

function isPurchaseOnlyAccount(acc: GlAccount): boolean {
  return (
    acc.account_group === "EXPENSE" &&
    (/\bpurchase\b/i.test(acc.name) || /\bcogs\b/i.test(acc.name) || /import\s*purchase/i.test(acc.name))
  );
}

function isSalesOnlyAccount(acc: GlAccount): boolean {
  return acc.account_group === "REVENUE" && /\bsale(s)?\b/i.test(acc.name);
}

export function predictLedgerMappings(params: {
  voucherType: string;
  partyName?: string;
  narration?: string;
  itemDescriptions?: string[];
  accounts: GlAccount[];
  historicalVouchers: Voucher[];
  historicalJournalLines: HistoricalJournalLineLite[];
  limit?: number;
}): { predictions: LedgerPrediction[]; recommendedPair: JournalPairPrediction | null } {
  const {
    voucherType,
    partyName = "",
    narration = "",
    itemDescriptions = [],
    accounts,
    historicalVouchers,
    historicalJournalLines,
    limit = 5,
  } = params;

  if (!accounts.length) return { predictions: [], recommendedPair: null };

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const combinedQuery = `${partyName} ${narration} ${itemDescriptions.join(" ")}`.trim();
  const queryTokens = new Set(tokenize(combinedQuery));
  const partyNorm = partyName.trim().toLowerCase();

  // Group journal lines by voucher_id once for O(N) lookup
  const linesByVoucher = new Map<string, HistoricalJournalLineLite[]>();
  for (const jl of historicalJournalLines) {
    if (!jl.account_id) continue;
    const list = linesByVoucher.get(jl.voucher_id);
    if (list) list.push(jl);
    else linesByVoucher.set(jl.voucher_id, [jl]);
  }

  const scoreMap = new Map<
    string,
    { drHits: number; crHits: number; weight: number; reasons: Set<string>; source: "HISTORY" | "DOMAIN_RULE" | "HYBRID" }
  >();

  const bump = (
    accId: string,
    side: "Dr" | "Cr",
    w: number,
    reason: string,
    src: "HISTORY" | "DOMAIN_RULE"
  ) => {
    const existing = scoreMap.get(accId);
    if (!existing) {
      scoreMap.set(accId, {
        drHits: side === "Dr" ? w : 0,
        crHits: side === "Cr" ? w : 0,
        weight: w,
        reasons: new Set([reason]),
        source: src,
      });
    } else {
      if (side === "Dr") existing.drHits += w;
      else existing.crHits += w;
      existing.weight += w;
      existing.reasons.add(reason);
      if (existing.source !== src) existing.source = "HYBRID";
    }
  };

  // 1. Historical party + narration similarity scoring
  for (const v of historicalVouchers) {
    if (v.status === "CANCELLED") continue;
    const vParty = (v.party_name || "").trim().toLowerCase();
    const partyMatch =
      partyNorm.length >= 2 &&
      vParty.length >= 2 &&
      (vParty === partyNorm || vParty.includes(partyNorm) || partyNorm.includes(vParty));

    const vTokens = tokenize(`${v.party_name || ""} ${v.narration || ""}`);
    let overlap = 0;
    for (const tk of vTokens) {
      if (queryTokens.has(tk)) overlap++;
    }

    const typeMatch = v.voucher_type === voucherType;
    // Never let Purchase/Expense vouchers pollute Sales Revenue predictions (or vice versa)
    if (voucherType === "SALES" && (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE")) continue;
    if (voucherType === "PURCHASE" && v.voucher_type === "SALES") continue;
    if (!partyMatch && overlap === 0 && !typeMatch) continue;

    const relevance = (partyMatch ? 4.5 : 0) + overlap * 1.1 + (typeMatch ? 1.2 : 0);
    if (relevance < 1.0) continue;

    const vLines = linesByVoucher.get(v.id) ?? [];
    for (const line of vLines) {
      const acc = line.account_id ? accountById.get(line.account_id) : undefined;
      if (!acc || isTaxOrCashControlAccount(acc)) continue;
      if (voucherType === "SALES" && (isPurchaseOnlyAccount(acc) || acc.account_group === "EXPENSE")) continue;
      if (voucherType === "PURCHASE" && isSalesOnlyAccount(acc)) continue;
      // Skip the party personal control ledger itself when predicting expense/revenue/offset GL
      if (partyNorm && acc.name.toLowerCase().includes(partyNorm) && voucherType !== "JOURNAL") continue;
      const side: "Dr" | "Cr" = Number(line.debit || 0) >= Number(line.credit || 0) ? "Dr" : "Cr";
      const reason = partyMatch
        ? `Historical voucher match (${v.voucher_number})`
        : `Similar narration history (${v.voucher_number})`;
      bump(acc.id, side, relevance, reason, "HISTORY");
    }
  }

  // 2. Semantic accounting rule scoring (even before historical entries exist!)
  for (const rule of DOMAIN_LEDGER_RULES) {
    if (!rule.keywords.test(combinedQuery)) continue;
    // For Sales invoices, only allow Revenue/Income accounts from freight/service rules — never suggest Purchase/Expense heads
    if (voucherType === "SALES" && rule.preferredGroup.every((g) => g === "EXPENSE")) continue;
    const preferredSide =
      rule.sideByVoucher?.[voucherType] ?? (voucherType === "SALES" ? "Cr" : "Dr");
    const matchingAccounts = accounts.filter(
      (a) =>
        rule.accountMatchers.test(`${a.name} ${a.sub_group || ""}`) &&
        (rule.preferredGroup.includes(a.account_group) || rule.preferredGroup.length === 0) &&
        !(voucherType === "SALES" && (isPurchaseOnlyAccount(a) || a.account_group === "EXPENSE")) &&
        !(voucherType === "PURCHASE" && isSalesOnlyAccount(a))
    );
    for (const acc of matchingAccounts) {
      bump(acc.id, preferredSide, 3.2, rule.label, "DOMAIN_RULE");
    }
  }

  // 3. Fallback default voucher-type primary accounts when user hasn't typed much yet
  if (scoreMap.size === 0) {
    const defaultMatcher =
      voucherType === "SALES"
        ? { groups: ["REVENUE"] as GlAccount["account_group"][], side: "Cr" as const, reason: "Default Revenue Account for Sales" }
        : voucherType === "PURCHASE"
          ? { groups: ["EXPENSE", "ASSET"] as GlAccount["account_group"][], side: "Dr" as const, reason: "Default Purchase / Expense Account" }
          : { groups: ["EXPENSE", "ASSET"] as GlAccount["account_group"][], side: "Dr" as const, reason: "Common Operating Ledger" };
    for (const acc of accounts) {
      if (isTaxOrCashControlAccount(acc)) continue;
      if (defaultMatcher.groups.includes(acc.account_group)) {
        const boost = /sales|purchase|cogs|stock|bank|cash|expense/i.test(acc.name) ? 1.5 : 0.7;
        bump(acc.id, defaultMatcher.side, boost, defaultMatcher.reason, "DOMAIN_RULE");
      }
    }
  }

  const maxWeight = Math.max(1, ...Array.from(scoreMap.values()).map((x) => x.weight));
  const predictions: LedgerPrediction[] = Array.from(scoreMap.entries())
    .map(([accId, meta]) => {
      const acc = accountById.get(accId)!;
      const conf = Math.min(98, Math.max(35, Math.round((meta.weight / maxWeight) * 92 + 5)));
      const preferredSide: "Dr" | "Cr" = meta.drHits >= meta.crHits ? "Dr" : "Cr";
      return {
        accountId: acc.id,
        accountName: acc.name,
        glCode: acc.gl_code,
        accountGroup: acc.account_group,
        preferredSide,
        confidence: conf,
        reason: Array.from(meta.reasons).slice(0, 2).join(" • "),
        source: meta.source,
      };
    })
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, limit);

  // Recommend Dr + Cr pair for Journal vouchers
  let recommendedPair: JournalPairPrediction | null = null;
  if (predictions.length > 0) {
    const bestDr =
      predictions.find((p) => p.preferredSide === "Dr") ?? predictions[0];
    const bankOrCashOrCreditor = accounts.find(
      (a) =>
        a.id !== bestDr.accountId &&
        (/bank|icici|hdfc|sbi|cash/i.test(a.name) ||
          (voucherType === "JOURNAL" && /payable|duties|tds|creditors/i.test(a.name)))
    );
    const bestCr =
      predictions.find((p) => p.accountId !== bestDr.accountId && p.preferredSide === "Cr") ??
      (bankOrCashOrCreditor
        ? {
            accountId: bankOrCashOrCreditor.id,
            accountName: bankOrCashOrCreditor.name,
            confidence: bestDr.confidence,
            reason: bestDr.reason,
          }
        : null);

    if (bestDr && bestCr && bestDr.accountId !== bestCr.accountId) {
      recommendedPair = {
        debitAccountId: bestDr.accountId,
        debitAccountName: bestDr.accountName,
        creditAccountId: bestCr.accountId,
        creditAccountName: bestCr.accountName,
        confidence: Math.min(96, Math.round((bestDr.confidence + bestCr.confidence) / 2)),
        reason: bestDr.reason,
      };
    }
  }

  return { predictions, recommendedPair };
}

export function evaluateRealTimeEntryAutomation(params: {
  voucherType: string;
  isGstRegistered: boolean;
  isImportExport: boolean;
  companyStateCode: string;
  partyName: string;
  partyGstin: string;
  placeOfSupply: string;
  narration: string;
  itemDescriptions: string[];
  grandTotalInr: number;
  isCashLedgerSelected?: boolean;
  selectedItemUnit?: string;
  selectedItemUnitLocked?: boolean;
  accounts: GlAccount[];
  historicalVouchers: Voucher[];
  historicalJournalLines: HistoricalJournalLineLite[];
}): RealTimeAutomationSnapshot {
  const { predictions, recommendedPair } = predictLedgerMappings({
    voucherType: params.voucherType,
    partyName: params.partyName,
    narration: params.narration,
    itemDescriptions: params.itemDescriptions,
    accounts: params.accounts,
    historicalVouchers: params.historicalVouchers,
    historicalJournalLines: params.historicalJournalLines,
  });

  const partyStateCode = /^\d{2}/.test(params.partyGstin.trim())
    ? params.partyGstin.trim().slice(0, 2)
    : /^\d{2}/.test(params.placeOfSupply.trim())
      ? params.placeOfSupply.trim().slice(0, 2)
      : "";

  let gstSupplyMode: RealTimeAutomationSnapshot["gstSupplyMode"] = "NON_GST_OR_EXEMPT";
  if (params.isImportExport) {
    gstSupplyMode = "IMPORT_BOE_IGST";
  } else if (params.isGstRegistered) {
    gstSupplyMode =
      partyStateCode && params.companyStateCode && partyStateCode !== params.companyStateCode
        ? "INTER_STATE_IGST"
        : "INTRA_STATE_CGST_SGST";
  }

  const ewayBillRequired =
    params.isGstRegistered &&
    (params.voucherType === "SALES" || params.voucherType === "PURCHASE") &&
    params.grandTotalInr > 50000;
  const ewayReason = ewayBillRequired
    ? "Rule 138 CGST: Goods value > ₹50,000 requires E-Way Bill"
    : "Up to ₹50,000 EWB threshold";

  let tdsSuggestion: RealTimeAutomationSnapshot["tdsSuggestion"] = null;
  const corpus = `${params.partyName} ${params.narration} ${params.itemDescriptions.join(" ")}`;
  for (const rule of DOMAIN_LEDGER_RULES) {
    if (rule.tdsSection && rule.tdsRatePct && rule.keywords.test(corpus)) {
      if (
        (rule.tdsSection === "194C" && params.grandTotalInr > 30000) ||
        (rule.tdsSection === "194J(ba)" && params.grandTotalInr > 0) ||
        (rule.tdsSection === "194J" && params.grandTotalInr > 50000) ||
        (rule.tdsSection === "194I" && params.grandTotalInr > 50000) ||
        (rule.tdsSection === "194H" && params.grandTotalInr > 20000) ||
        (rule.tdsSection === "194A" && params.grandTotalInr > 10000) ||
        (rule.tdsSection === "194T" && params.grandTotalInr > 20000) ||
        (rule.tdsSection === "194Q" && params.grandTotalInr > 5000000) ||
        (!["194C", "194J(ba)", "194J", "194I", "194H", "194A", "194T", "194Q"].includes(rule.tdsSection) && params.grandTotalInr > 20000)
      ) {
        tdsSuggestion = {
          section: rule.tdsSection,
          ratePct: rule.tdsRatePct,
          reason: `${rule.label} triggered on entry amount ₹${params.grandTotalInr.toLocaleString("en-IN")}`,
        };
        break;
      }
    }
  }
  if (!tdsSuggestion && params.voucherType === "PURCHASE" && params.grandTotalInr > 5000000) {
    tdsSuggestion = {
      section: "194Q",
      ratePct: 0.1,
      reason: "Sec 194Q: High-value purchase exceeding ₹50L threshold (0.10% / 5% No-PAN)",
    };
  }

  const complianceAlerts: RealTimeAutomationSnapshot["complianceAlerts"] = [];
  if (params.isCashLedgerSelected && params.grandTotalInr > 10000 && params.voucherType !== "SALES") {
    complianceAlerts.push({
      code: "SEC_40A_3",
      severity: "warn",
      message: "Sec 40A(3): Cash payment > ₹10,000 may be disallowed in Income Tax Audit (3CD Clause 21d).",
    });
  }
  if (params.isCashLedgerSelected && params.grandTotalInr >= 200000 && (params.voucherType === "SALES" || params.voucherType === "RECEIPT")) {
    complianceAlerts.push({
      code: "SEC_269ST",
      severity: "block",
      message: "Sec 269ST: Single cash receipt >= ₹2,00,000 attracts 100% penalty.",
    });
  }
  if (params.voucherType === "JOURNAL" && params.grandTotalInr >= 100000) {
    complianceAlerts.push({
      code: "SA_240_JV",
      severity: "info",
      message: "SA 240 Audit Flag: High-value manual journal entry (≥ ₹1L) — ensure clear narration & supporting ref.",
    });
  }
  if (params.selectedItemUnit && params.selectedItemUnitLocked) {
    complianceAlerts.push({
      code: "UOM_LOCK",
      severity: "info",
      message: `Item unit '${params.selectedItemUnit}' locked after prior transactions (alter via Unit Master only).`,
    });
  }

  return {
    gstSupplyMode,
    ewayBillRequired,
    ewayReason,
    tdsSuggestion,
    complianceAlerts,
    predictions,
    recommendedPair,
  };
}
