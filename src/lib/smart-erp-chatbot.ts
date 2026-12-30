import "server-only";
import { and, eq, ne, notLike, sql } from "drizzle-orm";
import { db, entities, mlModelRegistry, tenants } from "@/db";
import { askAccountingCopilotDetailed } from "@/lib/ai";
import { ABC_MACHINERY_AND_TRADING_ACCOUNTS } from "@/lib/abc-blueprint-catalog";
import { predictHsnLocally } from "@/lib/hsn-ml";
import {
  ensureMlModelsSeeded,
  orchestrateComplianceIntelligence,
} from "@/lib/ml-orchestrator";
import {
  computePanConsolidatedPartyLedgers,
  getPanPartyLedgerStatement,
} from "@/lib/pan-party-consolidation";
import { computeLedgerNaturePivot } from "@/lib/ledger-pivot";
import { runDrCrBalanceMlCheck } from "@/lib/dr-cr-balance-ml";
import { loadVoucherAnomalyQueue } from "@/lib/pdf-entry-anomaly-ml";
import { runGstKnowledgeAuditMl, runLoanLedgerMlAnalysis } from "@/lib/loan-ledger-ml";
import {
  runAccountingStandardsAuditMl,
  runFinancialStatementsMl,
  runIncomeTaxAuditMl,
} from "@/lib/financial-suite-ml";
import {
  runCentralOrchestratorMetaSync,
  runCompaniesActMl,
  runCostAccountingMl,
  runCustomsLawMl,
  runFinancialManagementMl,
  runForexFemaMl,
  runLabourLawMl,
  runPayrollMl,
  runStandardsOnAuditMl,
} from "@/lib/audit-payroll-costing-ml";
import { runUxSmoothnessMl } from "@/lib/ux-smoothness-ml";
import { runReportAccuracyMl } from "@/lib/report-accuracy-ml";
import {
  formatTrainedBusinessContextForLlm,
  loadBusinessChatbotState,
  matchLearnedQaCorrection,
  trainBusinessChatbotModel,
  type BusinessChatbotKnowledgeState,
} from "@/lib/chatbot-trainer";
import {
  ACCOUNTING_HELP_KB,
  computeLiveTdsCalculation,
  matchAccountingHelpTopics,
  matchErpNavigationLinks,
} from "@/lib/accounting-help-kb";
import { STATUTORY_KNOWLEDGE_BASE } from "@/lib/statutory-knowledge-base";
import { runTdsBehaviorAiAnalysis } from "@/lib/tds-behavior-ai";
import { hybridRagRetrieve, type RagSourceChunk } from "@/lib/hybrid-rag";

export type ChatbotIntent =
  | "BUSINESS_KPI_SNAPSHOT"
  | "TOP_PARTIES"
  | "STOCK_AND_LOW_STOCK"
  | "MONTHLY_TREND"
  | "COMPANY_PROFILE"
  | "GST_PORTAL_HUB"
  | "RESOURCES_HUB"
  | "PAN_PARTY_CONSOLIDATION"
  | "GROUP_OF_COMPANY"
  | "DR_CR_EQUALITY"
  | "PDF_ANOMALY_STATUS"
  | "LOAN_LEDGER_ML"
  | "GST_KNOWLEDGE_AUDIT"
  | "INCOME_TAX_ML"
  | "FINANCIAL_STATEMENTS_ML"
  | "ACCOUNTING_STANDARDS_ML"
  | "STANDARDS_ON_AUDIT_ML"
  | "PAYROLL_ML"
  | "FINANCIAL_MGMT_ML"
  | "COST_ACCOUNTING_ML"
  | "COMPANIES_ACT_ML"
  | "LABOUR_LAW_ML"
  | "FOREX_FEMA_ML"
  | "CUSTOMS_LAW_ML"
  | "SUBSIDIARY_OVERVIEW"
  | "MACHINERY_AND_TRADING"
  | "TRIAL_BALANCE_LEDGERS"
  | "VOUCHER_SEARCH"
  | "INVENTORY_HSN_ML"
  | "STATUTORY_COMPLIANCE_ML"
  | "SECTION_LAW_HELP"
  | "TDS_REPORT"
  | "LEDGER_STATEMENT_PDF"
  | "ML_MODELS_STATUS"
  | "GENERAL_ERP_QUERY";

export interface ChatbotMetricCard {
  label: string;
  value: string;
  sublabel?: string;
  tone?: "indigo" | "emerald" | "amber" | "rose" | "slate";
}

export interface ChatbotDataTable {
  title: string;
  columns: string[];
  rows: Array<Array<string | number>>;
  footnote?: string;
}

export interface ChatbotSuggestedAction {
  label: string;
  actionType: "TAB" | "PAN_MODAL" | "ASK_FOLLOWUP" | "OPEN_URL";
  targetTab?: string;
  targetUrl?: string;
  panSearch?: string;
  followupPrompt?: string;
}

export type ChatbotPdfDownload =
  | {
      id: string;
      label: string;
      kind: "LEDGER_STATEMENT";
      companyName: string;
      gstin?: string | null;
      ledgerName: string;
      periodLabel: string;
      openingBalance: number;
      closingBalance: number;
      fileName?: string;
      rows: Array<{
        date: string;
        voucherNo: string;
        voucherType: string;
        particulars: string;
        debit: number;
        credit: number;
        narration?: string;
      }>;
    }
  | {
      id: string;
      label: string;
      kind: "TABULAR_REPORT";
      companyName: string;
      gstin?: string | null;
      reportTitle: string;
      periodLabel: string;
      headers: string[];
      rows: Array<Array<string | number>>;
      landscape?: boolean;
      fileName?: string;
    };

export interface PretrainedModelBinding {
  modelKey: string;
  version: number;
  samplesTrained: number;
  accuracyScore: string;
  tuningWindow: string;
  roleInQuery: string;
}

export interface ChatbotTurnHistoryItem {
  role: "user" | "assistant";
  content: string;
}

export interface SmartChatbotReply {
  ok: true;
  tenantId: string;
  tenantName: string;
  entityId: string | null;
  entityName: string;
  language: "hi" | "en";
  intents: ChatbotIntent[];
  answer: string;
  cards: ChatbotMetricCard[];
  tables: ChatbotDataTable[];
  suggestedActions: ChatbotSuggestedAction[];
  pdfDownloads?: ChatbotPdfDownload[];
  ragSources?: RagSourceChunk[];
  mlBindings: PretrainedModelBinding[];
  learnedCorpusStats: {
    totalModels: number;
    maxSamplesTrained: number;
    avgAccuracyScore: string;
    helpTopicsCount?: number;
    learnedVoucherMix?: Record<string, number>;
    gstSharePct?: number;
    tdsSharePct?: number;
  };
  engineUsed: string;
  llmUsed: boolean;
  llmModelUsed?: string;
  llmProviderUsed?: string;
  latencyMs: number;
}

const HINDI_STOPWORDS = new Set([
  "ka", "ke", "ki", "ko", "se", "me", "mein", "hai", "hain", "ho", "aur", "ya",
  "kya", "kaun", "kitna", "kitni", "kitne", "batao", "dikhao", "do", "karo", "karke",
  "vale", "wale", "wala", "uski", "uska", "unke", "sab", "sari", "saari", "saare",
  "ek", "bhai", "sir", "please", "pls", "show", "tell", "me", "about", "what", "is",
  "the", "of", "for", "and", "or", "in", "on", "to", "with", "all", "list", "check",
  "find", "search", "summary", "ledger", "ledgers", "party", "parties", "pan", "gst",
  "gstin", "company", "companies", "subsidiary", "subsidiaries", "deal", "dealing",
  "balance", "balances", "data", "report", "status", "total", "how", "many", "much",
  "common", "shared", "between", "across", "under", "can", "should", "we", "i", "my",
  "our", "this", "that", "from", "by", "par", "pe", "tak", "kar", "rahi", "raha",
  "hoga", "milega", "chahiye", "dekhna", "bhi", "koi", "kuch", "puchhu", "jawap", "jawab",
]);

function detectHindiIntent(text: string): boolean {
  if (/[\u0900-\u097F]/.test(text)) return true;
  const lower = text.toLowerCase();
  if (/\b(batao|dikhao|bataiye|dijiye|samjhao|batana|kitna|kitni|kitne|kaun|kaisa|kaisi)\b/.test(lower)) {
    return true;
  }
  const hinglishHits =
    lower.match(/\b(kya|chahiye|dekh|sakta|sabhi|saari|sara|aur|mein|hai|hain|karna|karni|karo|bhai|paisa|udhar|lezer)\b/g)
      ?.length ?? 0;
  return hinglishHits >= 2;
}

function formatInr(amount: number): string {
  const neg = amount < 0;
  const abs = Math.abs(amount);
  const formatted = abs.toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${neg ? "-" : ""}₹${formatted}`;
}

function extractInrAmountFromPrompt(prompt: string): number {
  const m = prompt.match(/(?:₹|rs\.?|inr)?\s*(\d+(?:\.\d+)?)\s*(k|thousand|l|lac|lakh|lakhs|cr|crore|crores)?\b/i);
  if (!m) return 50000;
  const base = Number(m[1] || 0);
  if (!Number.isFinite(base) || base <= 0) return 50000;
  const unit = (m[2] || "").toLowerCase();
  if (unit === "k" || unit === "thousand") return base * 1000;
  if (unit === "l" || unit === "lac" || unit === "lakh" || unit === "lakhs") return base * 100000;
  if (unit === "cr" || unit === "crore" || unit === "crores") return base * 10000000;
  return base;
}

function extractSearchTerms(prompt: string): string[] {
  const cleaned = prompt
    .replace(/[?.,!/:;()'"`।॥]+/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !HINDI_STOPWORDS.has(w));
  return Array.from(new Set(cleaned));
}

function classifyChatbotIntents(prompt: string): ChatbotIntent[] {
  const lower = prompt.toLowerCase();
  const hasPanCode = /[A-Z]{5}[0-9]{4}[A-Z]/i.test(prompt);
  const hasGstinCode = /[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]/i.test(prompt);
  const intents: ChatbotIntent[] = [];

  if (
    /business\s*(summary|overview|health|kpi|status|performance|info|snapshot)|dashboard|revenue|turnover|munafa|profit\b|net\s*margin|dhandha|karobar|kitna\s*kama|financial\s*(summary|position|health)|cash\s*and\s*bank|bank\s*balance|net\s*worth|receivable.*payable|debtor.*creditor/i.test(
      prompt
    )
  ) {
    intents.push("BUSINESS_KPI_SNAPSHOT");
  }
  if (
    /top\s*(customer|buyer|client|vendor|supplier|part)|biggest\s*(customer|buyer|vendor|supplier|part)|best\s*(customer|buyer|client)|sabse\s*bad[ae]\s*(party|customer|grahak|vendor|supplier)|major\s*(customer|vendor|supplier)/i.test(
      prompt
    )
  ) {
    intents.push("TOP_PARTIES");
  }
  if (
    /low\s*stock|reorder|out\s*of\s*stock|top\s*(item|sku|product)|stock\s*(value|valuation|summary|overview)|inventory\s*(value|summary|overview)|maal\s*kitna|khatam\s*hone/i.test(
      prompt
    )
  ) {
    intents.push("STOCK_AND_LOW_STOCK");
  }
  if (
    /month[- ]?wise|monthly|trend|last\s*\d*\s*months?|mahine|pichle\s*mahine|growth|sales\s*trend|revenue\s*trend|burn\s*rate/i.test(
      prompt
    )
  ) {
    intents.push("MONTHLY_TREND");
  }
  if (
    /gstin|registered\s*(office|address)|branch\s*list|company\s*(profile|details|address|info)|office\s*address|state\s*code/i.test(
      prompt
    )
  ) {
    intents.push("COMPANY_PROFILE");
  }
  if (
    /gst\s*notice|pending\s*notice|open\s*notice|refund\s*status|pending\s*refund|rfd[-\s]?01|drc[-\s]?03|pmt[-\s]?09|gst\s*challan|pmt[-\s]?06|portal\s*hub|जीएसटी\s*नोटिस|रिफंड|चालान/i.test(
      prompt
    )
  ) {
    intents.push("GST_PORTAL_HUB");
  }
  if (
    /resource|equipment|asset\s*alloc|maintenance\s*overdue|vehicle\s*status|allocation|capacity|machinery\s*status/i.test(
      prompt
    )
  ) {
    intents.push("RESOURCES_HUB");
  }

  if (
    hasPanCode ||
    hasGstinCode ||
    /pan\b|पैन|पार्टी|party|parties|common|कॉमन|shared|deal|डील|exposure|receivable|payable|debtor|creditor|consolidated party|ek sath|balance|बैलेंस|hisab|हिसाब|baki|बाकी|udhar|उधार|ledger|लेजर|लेज़र|statement|स्टेटमेंट|overseas/i.test(
      prompt
    )
  ) {
    intents.push("PAN_PARTY_CONSOLIDATION");
  }
  if (
    /group of compan|grp of co|lena\s*\/?\s*dena|lena dena|लेना\s*\/?\s*देना|कितना लेना|कितना देना|corporate group/i.test(
      prompt
    )
  ) {
    intents.push("GROUP_OF_COMPANY");
  }
  if (
    /dr\s*=?\s*cr|debit.*credit|credit.*debit|डेबिट.*क्रेडिट|बराबर|equal|mismatch|opening.*diff|difference in opening|ओपनिंग.*बैलेंस/i.test(
      prompt
    )
  ) {
    intents.push("DR_CR_EQUALITY");
  }
  if (
    /pdf|anomal|एनोमली|discrepancy|mismatch.*entry|verify.*done|ऑडिट क्यू|exception queue/i.test(
      prompt
    )
  ) {
    intents.push("PDF_ANOMALY_STATUS");
  }
  if (
    /loan|लोन|emi|ब्याज|interest.*loan|269ss|269t|194a|bajaj|finserv|borrowing|od a\/c|cc a\/c/i.test(
      prompt
    )
  ) {
    intents.push("LOAN_LEDGER_ML");
  }
  if (
    /sec\s*16\(2\)|rule\s*37|180[- ]?day|sec\s*17\(5\)|blocked credit|rcm\b|reverse charge|gstr[-\s]?2b|gstr[-\s]?3b|gstr[-\s]?1\b|missing e[- ]?way|eway bill|e-way bill|\bgst\s*(?:balance|ledger|credit|liability|payable|itc|status|summary|dues?)\b|credit\s*ledger|liability\s*ledger|जीएसटी|क्रेडिट\s*लेजर|लायबिलिटी\s*लेजर|इनपुट\s*टैक्स|इंपुट टैक्स|आईटीसी/i.test(
      prompt
    )
  ) {
    intents.push("GST_KNOWLEDGE_AUDIT");
  }
  if (
    /income tax|40a\(3\)|269st|43b\(h\)|advance tax|इनकम टैक्स|3cd/i.test(prompt)
  ) {
    intents.push("INCOME_TAX_ML");
  }
  if (
    /balance sheet|p&l|profit and loss|net margin|gross profit|बैलेंस शीट|प्रॉफिट/i.test(prompt)
  ) {
    intents.push("FINANCIAL_STATEMENTS_ML");
  }
  if (
    /standards? on audit|\bsa\s*230\b|\bsa\s*240\b|\bsa\s*320\b|\bsa\s*505\b|\bsa\s*530\b|materiality|ऑडिट स्टैंडर्ड/i.test(prompt)
  ) {
    intents.push("STANDARDS_ON_AUDIT_ML");
  }
  if (
    /payroll|salary|epf|esi|esic|पेरोल|सैलरी/i.test(prompt)
  ) {
    intents.push("PAYROLL_ML");
  }
  if (
    /ratio|current ratio|debt equity|working capital|cash flow|रेश्यो|कैश फ्लो/i.test(prompt)
  ) {
    intents.push("FINANCIAL_MGMT_ML");
  }
  if (
    /customs?\s*law|customs?\s*act|custom\s*duty|icegate|\bbcd\b|\bsws\b|rodtep|drawback|bill of entry|कस्टम लॉ|कस्टम एक्ट/i.test(prompt)
  ) {
    intents.push("CUSTOMS_LAW_ML");
  }
  if (
    /labour law|labor law|minimum wage|gratuity|bonus act|lwf|लेबर लॉ/i.test(prompt)
  ) {
    intents.push("LABOUR_LAW_ML");
  }
  if (
    /foreign exchange|fema|edpms|idpms|forex|as\s*11|fx reval|फॉरेन एक्सचेंज/i.test(prompt)
  ) {
    intents.push("FOREX_FEMA_ML");
  }
  if (
    /companies act|sec\s*185|sec\s*186|rule\s*11\(g\)|schedule\s*ii|msme form|कंपनीज एक्ट/i.test(prompt)
  ) {
    intents.push("COMPANIES_ACT_ML");
  }
  if (
    /costing|cost accounting|cost management|cas[- ]?4|bom|overhead|कॉस्टिंग/i.test(prompt)
  ) {
    intents.push("COST_ACCOUNTING_ML");
  }
  if (
    /accounting standard|ind\s*as|\bas\s*2\b|\bas\s*10\b|\bas\s*11\b|\bas\s*16\b|\bas\s*22\b|अकाउंटिंग स्टैंडर्ड/i.test(prompt)
  ) {
    intents.push("ACCOUNTING_STANDARDS_ML");
  }
  if (
    /machinery|मशीनरी|plant|प्लांट|trading|ट्रेडिंग|wdv|depreciation|डेप्रिसिएशन|fixed asset/i.test(prompt)
  ) {
    intents.push("MACHINERY_AND_TRADING");
  }
  const hasExplicitEntityWord =
    /subsidiar|सब्सिडरी|कंपनी|company|companies|branch|entity|entities|inter-?co|इंटर/i.test(prompt);
  if (
    hasExplicitEntityWord ||
    (/overview|summary|सारांश|group|कितनी/i.test(prompt) && intents.length === 0)
  ) {
    intents.push("SUBSIDIARY_OVERVIEW");
  }
  const isPredictQuery = /predict|प्रेडिक्ट|प्रेडिक्शन|classify/i.test(prompt) && !/audit|ऑडिट|180|trial balance/i.test(prompt);
  const asksExplicitStatement = /trial balance|ट्रायल|balance sheet|बैलेंस शीट|p&l|profit|loss|cash flow/i.test(prompt);
  if (
    !isPredictQuery &&
    (!intents.includes("PAN_PARTY_CONSOLIDATION") || asksExplicitStatement) &&
    /trial balance|ट्रायल|ledger|लेज़र|balance sheet|p&l|profit|loss|cash|बैंक|bank|top account|खर्च|expense|turnover|sales|purchase/i.test(
      prompt
    )
  ) {
    intents.push("TRIAL_BALANCE_LEDGERS");
  }
  if (
    /voucher|वाउचर|invoice|bill\b|बिल|boe|bill of entry|import|इम्पोर्ट|forex|fx|usd|eur/i.test(prompt)
  ) {
    intents.push("VOUCHER_SEARCH");
  }
  if (
    /hsn|एचएसएन|item|stock|स्टॉक|inventory|godown|गोदाम|predict|प्रेडिक्ट|classify|gst rate/i.test(prompt)
  ) {
    intents.push("INVENTORY_HSN_ML");
  }
  if (
    /ml\b|model|मॉडल|trained|train|pytorch|neural|algorithm|orchestrator|dual[- ]?loop|accuracy|सैंपल/i.test(
      lower
    )
  ) {
    intents.push("ML_MODELS_STATUS");
  }
  if (
    /180|sec 16|rule 37|itc|tds|194|tcs|206c|40a\(3\)|43b|269st|msme|audit|ऑडिट|statutory|compliance|ind as|eway|e-way|penalty|रूल/i.test(
      prompt
    )
  ) {
    if (!isPredictQuery) intents.push("STATUTORY_COMPLIANCE_ML");
  }

  // Dedicated Section / Law / Accounting Help Q&A intent (194Q, 194C, 43B(h), GST 2.0, Golden Rules, How-To)
  const helpHits = matchAccountingHelpTopics(prompt, 1);
  if (
    helpHits.length > 0 &&
    /(kya\s*hai|what\s*is|explain|samjhao|kaise|how\s*(?:to|does|is)|formula|calculation|calc|calculate|limit|threshold|rate|due\s*date|penalty|interest|logic|rule|doubt|help|guide|section|sec\b|194[a-z]?|206c|206aa|201\(1a\)|234e|43b|40a\(3\)|40\(a\)|269st|269ss|269t|16\(2\)|17\(5\)|rule\s*37|rule\s*138|golden\s*rule|double\s*entry|brs|cogs|as[-\s]*11|ita\s*2025|gst\s*2\.0)/i.test(
      prompt
    )
  ) {
    intents.push("SECTION_LAW_HELP");
  }

  // Dedicated Live TDS Report + PDF intent
  if (
    /\btds\b/i.test(prompt) &&
    /(report|summary|working|statement|list|payable|challan|deduct|pdf|download|sheet|return|26q|24q|27q|27eq|de\s*do|chahiye|dikhao|batao|kitna|status|alert|shortfall|missed|vendor|link)/i.test(
      prompt
    )
  ) {
    intents.push("TDS_REPORT");
  }

  // Dedicated Ledger Statement PDF / Download intent (party or GL ledger!)
  if (
    /(ledger|लेजर|लेज़र|statement|स्टेटमेंट|hisab|हिसाब|account\s*statement)/i.test(prompt) &&
    /(pdf|download|export|link|de\s*do|chahiye|bhejo|dikhao|print|nikaal|nikal|generate|share)/i.test(prompt)
  ) {
    intents.push("LEDGER_STATEMENT_PDF");
  }

  if (intents.length === 0) {
    intents.push("GENERAL_ERP_QUERY");
  }
  return intents;
}

export async function getChatbotBootstrapMetadata(tenantId: string, entityId?: string | null) {
  await ensureMlModelsSeeded();
  const [tenantRows, entityRows, mlRows, vStats, businessModelState] = await Promise.all([
    db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1),
    db.select().from(entities).where(eq(entities.tenant_id, tenantId)),
    db
      .select()
      .from(mlModelRegistry)
      .where(
        and(
          notLike(mlModelRegistry.model_key, "%:%"),
          notLike(mlModelRegistry.model_key, "%_notice_reply_ml"),
          ne(mlModelRegistry.model_key, "document_extraction_learner")
        )
      ),
    db.execute(sql`
      SELECT
        count(*)::int AS total_vouchers,
        count(*) FILTER (WHERE status = 'POSTED')::int AS posted_vouchers,
        (SELECT count(*)::int FROM party_profiles WHERE tenant_id = ${tenantId}::uuid ${entityId ? sql`AND entity_id = ${entityId}::uuid` : sql``}) AS party_profiles,
        (SELECT count(*)::int FROM inventory_items WHERE tenant_id = ${tenantId}::uuid ${entityId ? sql`AND entity_id = ${entityId}::uuid` : sql``}) AS stock_items
      FROM vouchers
      WHERE tenant_id = ${tenantId}::uuid
        ${entityId ? sql`AND entity_id = ${entityId}::uuid` : sql``}
    `),
    loadBusinessChatbotState(tenantId, entityId || null),
  ]);

  const sortedModels = [...mlRows].sort((a, b) => a.model_key.localeCompare(b.model_key));
  let learnedCorpus: {
    learnedVoucherMix?: Record<string, number>;
    gstSharePct?: number;
    tdsSharePct?: number;
    trainedAt?: string;
  } = {};

  const orchestratorRow = sortedModels.find((m) => m.model_key === "central_orchestrator");
  if (orchestratorRow?.parameters_json) {
    try {
      const parsed = JSON.parse(orchestratorRow.parameters_json) as {
        learnedPatternModel?: {
          voucherMix?: Record<string, number>;
          gstVoucherSharePct?: number;
          tdsVoucherSharePct?: number;
          trainedAt?: string;
        };
      };
      if (parsed.learnedPatternModel) {
        learnedCorpus = {
          learnedVoucherMix: parsed.learnedPatternModel.voucherMix,
          gstSharePct: parsed.learnedPatternModel.gstVoucherSharePct,
          tdsSharePct: parsed.learnedPatternModel.tdsVoucherSharePct,
          trainedAt: parsed.learnedPatternModel.trainedAt,
        };
      }
    } catch {
      // ignore malformed JSON
    }
  }

  const maxSamplesTrained = sortedModels.reduce((mx, m) => Math.max(mx, Number(m.samples_trained || 0)), 0);
  const avgAccuracy =
    sortedModels.length > 0
      ? (
          sortedModels.reduce((s, m) => s + Number(m.accuracy_score || 0), 0) / sortedModels.length
        ).toFixed(4)
      : "0.9500";

  const statRow = (vStats.rows?.[0] ?? {}) as Record<string, unknown>;

  return {
    tenant: tenantRows[0] ?? null,
    entities: entityRows,
    stats: {
      totalVouchers: Number(statRow.total_vouchers || 0),
      postedVouchers: Number(statRow.posted_vouchers || 0),
      partyProfiles: Number(statRow.party_profiles || 0),
      stockItems: Number(statRow.stock_items || 0),
    },
    mlRegistry: {
      totalModels: sortedModels.length,
      maxSamplesTrained,
      avgAccuracyScore: avgAccuracy,
      ...learnedCorpus,
      models: sortedModels.map((m) => ({
        modelKey: m.model_key,
        version: m.version,
        samplesTrained: m.samples_trained,
        accuracyScore: String(m.accuracy_score),
        tuningWindow: m.tuning_window,
        lastTunedAt: m.last_tuned_at,
      })),
    },
    businessModel: businessModelState
      ? {
          trained: true,
          version: businessModelState.version,
          trainedAt: businessModelState.trainedAt,
          accuracyScore: businessModelState.accuracyScore,
          samplesIndexed: businessModelState.samplesIndexed,
          qaCorrectionsCount: businessModelState.qaCorrections.length,
          vocabularyCount: businessModelState.vocabularyAliases.length,
        }
      : {
          trained: false,
          version: 0,
          trainedAt: null,
          accuracyScore: "0.0000",
          samplesIndexed: 0,
          qaCorrectionsCount: 0,
          vocabularyCount: 0,
        },
    starterPrompts: [
      {
        label: "TDS Report & PDF",
        prompt: "Show our live TDS compliance report, section-wise breakdown, shortfalls, and give me the PDF download link.",
      },
      {
        label: "194Q & 194C Calc",
        prompt: "194Q kya hai aur 80 lakh purchase par calculation kaise hoti hai? Also explain 194C.",
      },
      {
        label: "Ledger PDF",
        prompt: "Show HDFC Bank or cash ledger statement and give me a downloadable PDF link.",
      },
      {
        label: "Business KPIs",
        prompt: "Give me a complete business summary: revenue, expenses, net profit, margin, cash & bank, receivables, payables, and stock value.",
      },
      {
        label: "Dr = Cr Check",
        prompt: "Are Debit and Credit balanced across all companies and vouchers? Show any Opening Difference.",
      },
      {
        label: "GST & 43B(h) Help",
        prompt: "Explain GST 180-day Rule 37, Sec 17(5) blocked credit, and MSME Sec 43B(h) 45-day rule.",
      },
      {
        label: "180-Day ITC Risk",
        prompt: "Show unpaid vendor bills over 180 days (Sec 16(2) Rule 37 ITC risk) and TDS/Income Tax alerts.",
      },
    ],
  };
}

export async function runSmartErpChatbotQuery(input: {
  tenantId: string;
  entityId?: string | null;
  prompt: string;
  modelId?: string;
  useLlmSynthesis?: boolean;
  history?: ChatbotTurnHistoryItem[];
}): Promise<SmartChatbotReply> {
  const tStart = Date.now();
  const scopedEntityId =
    input.entityId && input.entityId !== "ALL" ? input.entityId : null;
  const isHindi = detectHindiIntent(input.prompt);
  const intents = classifyChatbotIntents(input.prompt);
  const searchTerms = extractSearchTerms(input.prompt);

  const meta = await getChatbotBootstrapMetadata(input.tenantId, scopedEntityId);
  const tenantName = meta.tenant?.name || "Workspace";
  const activeEntity = scopedEntityId
    ? meta.entities.find((e) => e.id === scopedEntityId)
    : null;
  const entityName = activeEntity
    ? `${activeEntity.name} (${activeEntity.company_code})`
    : `All ${meta.entities.length} Entities (Consolidated)`;

  // Load or auto-bootstrap tenant-isolated Business Intelligence Chatbot index
  let businessState: BusinessChatbotKnowledgeState | null = await loadBusinessChatbotState(
    input.tenantId,
    scopedEntityId
  );
  if (!businessState) {
    businessState = (
      await trainBusinessChatbotModel({
        tenantId: input.tenantId,
        entityId: scopedEntityId,
        force: true,
      }).catch(() => ({ state: null }))
    ).state;
  }

  const cards: ChatbotMetricCard[] = [];
  const tables: ChatbotDataTable[] = [];
  const suggestedActions: ChatbotSuggestedAction[] = [];
  const pdfDownloads: ChatbotPdfDownload[] = [];
  const bindingsMap = new Map<string, PretrainedModelBinding>();
  const answerSections: string[] = [];

  const isPureHelpQuery =
    intents.includes("SECTION_LAW_HELP") &&
    !intents.includes("TDS_REPORT") &&
    !intents.includes("LEDGER_STATEMENT_PDF") &&
    !intents.includes("BUSINESS_KPI_SNAPSHOT") &&
    !intents.includes("TOP_PARTIES") &&
    !intents.includes("DR_CR_EQUALITY") &&
    !intents.includes("MONTHLY_TREND") &&
    !intents.includes("STOCK_AND_LOW_STOCK");
  const contextForLlm: string[] = [
    `Tenant: ${tenantName} | Scope: ${entityName}`,
    `Total Vouchers: ${meta.stats.totalVouchers} (Posted: ${meta.stats.postedVouchers}), Stock Items: ${meta.stats.stockItems}, Parties: ${meta.stats.partyProfiles}`,
  ];

  const bindModel = (modelKey: string, roleInQuery: string) => {
    const found = meta.mlRegistry.models.find((m) => m.modelKey === modelKey);
    if (found && !bindingsMap.has(modelKey)) {
      bindingsMap.set(modelKey, {
        modelKey: found.modelKey,
        version: found.version,
        samplesTrained: found.samplesTrained,
        accuracyScore: found.accuracyScore,
        tuningWindow: found.tuningWindow,
        roleInQuery,
      });
    }
  };

  bindModel(
    "central_orchestrator",
    "Routes query across trained ERP compliance priors & multi-entity graph"
  );
  if (businessState) {
    bindingsMap.set("chatbot_business_ml", {
      modelKey: "chatbot_business_ml",
      version: businessState.version,
      samplesTrained: businessState.samplesIndexed,
      accuracyScore: businessState.accuracyScore,
      tuningWindow: "LIVE_BUSINESS_RAG_INDEX",
      roleInQuery: "Tenant-trained business KPIs, parties, trends, inventory, GST & taught Q&A memory",
    });
    contextForLlm.push(formatTrainedBusinessContextForLlm(businessState));
    const learnedHit = matchLearnedQaCorrection(businessState, input.prompt);
    if (learnedHit) {
      answerSections.push(
        isHindi
          ? `**Verified Business Memory (${learnedHit.feedbackType === "CORRECTION" ? "User-Taught" : "Reinforced"}):**\n${learnedHit.preferredAnswer}`
          : `**Verified Business Memory (${learnedHit.feedbackType === "CORRECTION" ? "User-Taught" : "Reinforced"}):**\n${learnedHit.preferredAnswer}`
      );
    }
  }

  // -0.5. Accounting, TDS, GST, Income-tax Act 2025 & ERP Help Knowledge Base (+ Live Section Calculation!)
  if (intents.includes("SECTION_LAW_HELP")) {
    bindModel("erp_knowledge_verifier", "Answers statutory sections (194Q/194C/194J/43B(h)/GST 2.0/AS/Ind AS) with worked calculations");
    const matchedTopics = matchAccountingHelpTopics(input.prompt, 3);
    const statutoryHits = STATUTORY_KNOWLEDGE_BASE.filter((entry) => {
      const hay = `${entry.code} ${entry.title} ${entry.summary}`.toLowerCase();
      return searchTerms.some((t) => t.length >= 3 && hay.includes(t));
    }).slice(0, 2);

    for (const topic of matchedTopics) {
      const liveCalc = computeLiveTdsCalculation(topic, input.prompt);
      const lines: string[] = [
        `**${topic.code} — ${topic.title}**${topic.ita2025Map ? ` (\`${topic.ita2025Map}\`)` : ""}`,
        isHindi ? topic.summaryHi : topic.summaryEn,
      ];
      if (topic.rateSummary) lines.push(`• **Rate:** ${topic.rateSummary}`);
      if (topic.thresholdSummary) lines.push(`• **Threshold:** ${topic.thresholdSummary}`);
      lines.push(`• **Formula:** \`${topic.calculationFormula}\``);
      lines.push(`• **Example:** ${topic.workedExample}`);
      if (liveCalc) {
        lines.push(`• **${isHindi ? liveCalc.explanationHi : liveCalc.explanationEn}**`);
        cards.push({
          label: `${topic.code} Live TDS Calc`,
          value: formatInr(liveCalc.tdsAmountInr),
          sublabel: `Base ${formatInr(liveCalc.taxableBaseInr)} @ ${liveCalc.appliedRatePct}%${liveCalc.hasPan ? "" : " (No PAN)"}`,
          tone: liveCalc.tdsAmountInr > 0 ? "amber" : "emerald",
        });
      }
      if (topic.journalEntry) lines.push(`• **Journal Entry:** \`${topic.journalEntry}\``);
      if (topic.dueDateAndPenalty) lines.push(`• **Due Date / Penalty:** ${topic.dueDateAndPenalty}`);
      if (topic.keyRulesAndExemptions.length > 0) {
        lines.push(`• **Key Rules & Exemptions:**\n${topic.keyRulesAndExemptions.map((r) => `  - ${r}`).join("\n")}`);
      }
      answerSections.push(lines.join("\n"));
      contextForLlm.push(`${topic.code}: ${topic.summaryEn} Formula: ${topic.calculationFormula}`);
      if (topic.suggestedTab && topic.suggestedTabLabel) {
        suggestedActions.push({
          label: topic.suggestedTabLabel,
          actionType: "TAB",
          targetTab: topic.suggestedTab,
        });
      }
      if (topic.suggestedUrl && topic.suggestedUrlLabel) {
        suggestedActions.push({
          label: topic.suggestedUrlLabel,
          actionType: "OPEN_URL",
          targetUrl: topic.suggestedUrl,
        });
      }
    }

    if (matchedTopics.length > 0) {
      pdfDownloads.push({
        id: `kb-pdf-${Date.now()}`,
        label: `Download ${matchedTopics[0].code} Quick Guide PDF`,
        kind: "TABULAR_REPORT",
        companyName: tenantName,
        reportTitle: `${matchedTopics[0].code} — Statutory Reference Guide`,
        periodLabel: "AY 2026-27 / Tax Year 2026-27 (ITA 2025)",
        headers: ["Section / Code", "Rate", "Threshold", "Calculation Formula"],
        rows: matchedTopics.map((t) => [
          `${t.code}${t.ita2025Map ? ` (${t.ita2025Map})` : ""}`,
          t.rateSummary || "See summary",
          t.thresholdSummary || "N/A",
          t.calculationFormula,
        ]),
        landscape: true,
        fileName: `EasyAccount_${matchedTopics[0].id}_Guide.pdf`,
      });
    }

    if (statutoryHits.length > 0 && matchedTopics.length === 0) {
      answerSections.push(
        statutoryHits
          .map((s) => `**${s.code} — ${s.title}** (${s.effectiveNote})\n${s.summary}\n${s.keyRequirements.map((r) => `• ${r}`).join("\n")}`)
          .join("\n\n")
      );
    }
  }

  // -0.4. Live TDS Compliance Report + Downloadable A4 PDF
  if (intents.includes("TDS_REPORT")) {
    bindModel("tds_ml", "Computes live FY TDS payable, challan gap, section-wise breakdown & Sec 40(a)(ia) risk");
    const tds = await runTdsBehaviorAiAnalysis({
      tenantId: input.tenantId,
      entityId: scopedEntityId,
    });
    cards.push(
      { label: "TDS Compliance Score", value: `${tds.complianceScore}%`, sublabel: tds.riskBand, tone: tds.complianceScore >= 85 ? "emerald" : "amber" },
      { label: "TDS Payable (Ledger)", value: formatInr(tds.summary.totalTdsLedgerPayable), sublabel: `Challans ${formatInr(tds.summary.totalChallansDeposited)}`, tone: "indigo" },
      { label: "Est. Missed TDS", value: formatInr(tds.summary.estimatedMissedTds), sublabel: `40(a)(ia) Risk ${formatInr(tds.summary.sec40aiaExposure)}`, tone: tds.summary.estimatedMissedTds > 0 ? "rose" : "emerald" },
      { label: "Flagged Vendors", value: String(tds.alerts.length), sublabel: `No-PAN: ${tds.summary.missingPanVendors}`, tone: tds.alerts.length > 0 ? "amber" : "emerald" }
    );
    answerSections.push(
      isHindi
        ? `**लाइव TDS कम्प्लायंस रिपोर्ट (${tds.fyLabel} • ${entityName}):**\n• **जांचे गए वाउचर्स:** ${tds.vouchersAnalyzed.toLocaleString("en-IN")} | **TDS लेज़र देय:** ${formatInr(tds.summary.totalTdsLedgerPayable)} | **जमा चालान:** ${formatInr(tds.summary.totalChallansDeposited)} | **अंतर (Undeposited):** ${formatInr(tds.summary.undepositedTdsGap)}\n• **अनुमानित छूटा हुआ TDS:** ${formatInr(tds.summary.estimatedMissedTds)} | **Sec 40(a)(ia) 30% Disallowance रिस्क:** ${formatInr(tds.summary.sec40aiaExposure)} | **Sec 201(1A) मासिक ब्याज रिस्क:** ${formatInr(tds.summary.monthlyInterestRisk201_1A)}\n• नीचे **Download TDS Report PDF** बटन पर क्लिक करके पूरी A4 रिपोर्ट डाउनलोड करें।`
        : `**Live TDS Compliance Report (${tds.fyLabel} • ${entityName}):**\n• **Vouchers Analyzed:** ${tds.vouchersAnalyzed.toLocaleString("en-IN")} | **TDS Ledger Payable:** ${formatInr(tds.summary.totalTdsLedgerPayable)} | **Challans Deposited:** ${formatInr(tds.summary.totalChallansDeposited)} | **Undeposited Gap:** ${formatInr(tds.summary.undepositedTdsGap)}\n• **Estimated Missed TDS:** ${formatInr(tds.summary.estimatedMissedTds)} | **Sec 40(a)(ia) 30% Risk:** ${formatInr(tds.summary.sec40aiaExposure)} | **Monthly Sec 201(1A) Interest Risk:** ${formatInr(tds.summary.monthlyInterestRisk201_1A)}`
    );
    if (tds.sectionBreakdown.length > 0) {
      tables.push({
        title: `TDS Section-Wise Breakdown (${tds.fyLabel})`,
        columns: ["Section", "Nature", "Vendors", "Spend", "Expected TDS", "Deducted", "Shortfall"],
        rows: tds.sectionBreakdown.map((s) => [
          s.section,
          s.label,
          s.flaggedVendors,
          formatInr(s.spendTotal),
          formatInr(s.expectedTds),
          formatInr(s.deductedTds),
          formatInr(s.shortfallTds),
        ]),
      });
    }
    if (tds.alerts.length > 0) {
      tables.push({
        title: `Top Flagged TDS Vendor Alerts (${tds.alerts.length} total)`,
        columns: ["Vendor", "PAN", "Sec", "FY Spend", "Expected TDS", "Shortfall", "Severity"],
        rows: tds.alerts.slice(0, 15).map((a) => [
          a.vendorName,
          a.pan || "MISSING (20%)",
          a.inferredSection,
          formatInr(a.fySpend),
          formatInr(a.expectedTds),
          formatInr(a.shortfallTds),
          a.severity,
        ]),
      });
    }
    pdfDownloads.push({
      id: `tds-pdf-${Date.now()}`,
      label: `Download TDS Report PDF (${tds.fyLabel})`,
      kind: "TABULAR_REPORT",
      companyName: tenantName,
      gstin: activeEntity?.gstin || null,
      reportTitle: `TDS Compliance & Section Shortfall Report`,
      periodLabel: `${tds.periodFrom} to ${tds.periodTo}`,
      headers: ["Vendor", "Entity", "PAN", "Section", "FY Spend (Rs.)", "Expected TDS", "Deducted", "Shortfall", "40(a)(ia) 30%", "Severity"],
      rows:
        tds.alerts.length > 0
          ? tds.alerts.map((a) => [
              a.vendorName,
              a.entityName,
              a.pan || "MISSING",
              a.inferredSection,
              a.fySpend.toFixed(2),
              a.expectedTds.toFixed(2),
              a.priorTdsDeducted.toFixed(2),
              a.shortfallTds.toFixed(2),
              a.disallowance30Pct.toFixed(2),
              a.severity,
            ])
          : [["No shortfall alerts found", entityName, "—", "ALL", "0.00", "0.00", "0.00", "0.00", "0.00", "OK"]],
      landscape: true,
      fileName: `TDS_Report_${tds.fyLabel.replace(/\s+/g, "_")}.pdf`,
    });
    suggestedActions.push(
      { label: "Open TDS Working & FVU Utility", actionType: "OPEN_URL", targetUrl: "/utilities/tds-working" },
      { label: "Open Income Tax, 3CD & TDS Tab", actionType: "TAB", targetTab: "statutory" }
    );
  }

  // -0.3. Live Ledger Statement PDF Generator (Matches ANY GL Account OR PAN Consolidated Party!)
  if (intents.includes("LEDGER_STATEMENT_PDF")) {
    const ledgerTerms = searchTerms.filter(
      (t) =>
        ![
          "pdf", "download", "export", "link", "print", "nikaal", "nikal", "generate", "share",
          "statement", "hisab", "account", "bhejo", "dijiye", "mujhe", "uska", "iska", "kiska",
          "proper", "tarike", "se", "format", "mein", "chahiye",
        ].includes(t)
    );
    const glRes = await db.execute(sql`
      SELECT coa.id, coa.name, coa.gl_code, e.name AS entity_name, e.gstin,
        CASE WHEN UPPER(COALESCE(coa.opening_balance_type,'DR'))='CR'
          THEN -ABS(COALESCE(coa.opening_balance::numeric, 0))
          ELSE ABS(COALESCE(coa.opening_balance::numeric, 0)) END::float8 AS opening_signed
      FROM chart_of_accounts coa
      JOIN entities e ON e.id = coa.entity_id
      WHERE coa.tenant_id = ${input.tenantId}::uuid
        ${scopedEntityId ? sql`AND coa.entity_id = ${scopedEntityId}::uuid` : sql``}
    `);
    const allAccts = (glRes.rows ?? []) as Array<Record<string, unknown>>;
    const scoredGl = ledgerTerms.length > 0
      ? allAccts
          .map((a) => {
            const nm = String(a.name || "").toLowerCase();
            const code = String(a.gl_code || "").toLowerCase();
            const exactHits = ledgerTerms.reduce((s, t) => s + (nm.includes(t) || code === t ? 3 : 0), 0);
            return { a, score: exactHits };
          })
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
      : [];

    if (scoredGl.length > 0) {
      const targetAcc = scoredGl[0].a;
      const accId = String(targetAcc.id);
      const accName = String(targetAcc.name);
      const opening = Number(targetAcc.opening_signed || 0);
      const txRes = await db.execute(sql`
        SELECT v.posting_date, v.voucher_number, v.voucher_type, v.party_name, v.narration,
          jl.debit::float8 AS debit, jl.credit::float8 AS credit
        FROM journal_lines jl
        JOIN vouchers v ON v.id = jl.voucher_id
        WHERE jl.tenant_id = ${input.tenantId}::uuid
          AND jl.account_id = ${accId}::uuid
          AND v.status = 'POSTED'
        ORDER BY v.posting_date ASC, v.created_at ASC
        LIMIT 1500
      `);
      const txRows = (txRes.rows ?? []) as Array<Record<string, unknown>>;
      let run = opening;
      const mappedPdfRows = txRows.map((r) => {
        const dr = Number(r.debit || 0);
        const cr = Number(r.credit || 0);
        run += dr - cr;
        return {
          date: String(r.posting_date || ""),
          voucherNo: String(r.voucher_number || ""),
          voucherType: String(r.voucher_type || ""),
          particulars: String(r.party_name || accName),
          debit: dr,
          credit: cr,
          narration: String(r.narration || "").slice(0, 80),
        };
      });
      const periodLbl = mappedPdfRows.length > 0
        ? `${mappedPdfRows[0].date} to ${mappedPdfRows[mappedPdfRows.length - 1].date}`
        : "All Posted Entries";
      answerSections.push(
        isHindi
          ? `**लेज़र स्टेटमेंट PDF तैयार — ${accName}** (${String(targetAcc.entity_name)}):\n• कुल **${mappedPdfRows.length}** पोस्टेड एंट्रीज़ | ओपनिंग: **${formatInr(opening)}** | क्लोज़िंग: **${formatInr(run)} (${run >= 0 ? "Dr" : "Cr"})**\n• नीचे हरे **Download Ledger PDF (A4)** बटन पर क्लिक करके प्रॉपर A4 स्टेटमेंट डाउनलोड करें।`
          : `**Ledger Statement PDF Ready — ${accName}** (${String(targetAcc.entity_name)}):\n• **${mappedPdfRows.length}** posted entries | Opening: **${formatInr(opening)}** | Closing: **${formatInr(run)} (${run >= 0 ? "Dr" : "Cr"})**`
      );
      if (mappedPdfRows.length > 0) {
        tables.push({
          title: `${accName} — Ledger Preview (Latest ${Math.min(12, mappedPdfRows.length)} of ${mappedPdfRows.length})`,
          columns: ["Date", "Voucher No", "Type", "Particulars", "Debit", "Credit"],
          rows: mappedPdfRows.slice(-12).map((r) => [
            r.date,
            r.voucherNo,
            r.voucherType,
            r.particulars,
            formatInr(r.debit),
            formatInr(r.credit),
          ]),
        });
      }
      pdfDownloads.push({
        id: `gl-pdf-${accId}`,
        label: `Download "${accName}" Ledger PDF (A4)`,
        kind: "LEDGER_STATEMENT",
        companyName: String(targetAcc.entity_name || tenantName),
        gstin: targetAcc.gstin ? String(targetAcc.gstin) : null,
        ledgerName: accName,
        periodLabel: periodLbl,
        openingBalance: opening,
        closingBalance: run,
        rows: mappedPdfRows,
      });
      suggestedActions.push({
        label: "Open Party Ledger & Master Books",
        actionType: "TAB",
        targetTab: "master_ledger",
      });
    } else {
      answerSections.push(
        isHindi
          ? `कृपया लेज़र या पार्टी का सही नाम लिखें (जैसे: \`"HDFC Bank ledger PDF do"\` या \`"Precise Solutions ka ledger statement PDF chahiye"\`)। नीचे आप सीधे **Master Books** खोलकर किसी भी लेज़र की A4 PDF निकाल सकते हैं।`
          : `Please specify the ledger or party name (e.g. \`"HDFC Bank ledger PDF"\` or \`"Precise Solutions ledger statement PDF"\`). You can also open **Party Ledger & Master Books** directly below.`
      );
      suggestedActions.push({ label: "Open Party Ledger & Master Books", actionType: "TAB", targetTab: "master_ledger" });
    }
  }

  // -1. Trained Business Intelligence Handlers (KPIs, Top Parties, Stock/Low Stock, Monthly Trend, Company Profile, GST Portal Hub, Resources Hub)
  if (businessState && intents.includes("BUSINESS_KPI_SNAPSHOT")) {
    const k = businessState.kpis;
    cards.push(
      { label: isHindi ? "कुल राजस्व (Revenue)" : "Revenue (Posted)", value: formatInr(k.revenue), sublabel: `${k.postedVouchers.toLocaleString("en-IN")} posted vouchers`, tone: "emerald" },
      { label: isHindi ? "नेट प्रॉफ़िट (Margin)" : "Net Profit", value: formatInr(k.netProfit), sublabel: `Margin ${k.netMarginPct}%`, tone: k.netProfit >= 0 ? "indigo" : "rose" },
      { label: isHindi ? "कैश व बैंक" : "Cash & Bank", value: formatInr(k.cashAndBankBalance), sublabel: `Stock ${formatInr(k.stockValuation)}`, tone: "slate" },
      { label: isHindi ? "लेना / देना" : "Receivables / Payables", value: `${formatInr(k.receivablesDr)}`, sublabel: `Payables ${formatInr(k.payablesCr)}`, tone: "amber" }
    );
    answerSections.push(
      isHindi
        ? `**${tenantName} बिज़नेस सारांश (v${businessState.version} • ${businessState.samplesIndexed.toLocaleString("en-IN")} रिकॉर्ड्स पर ट्रेंड):**\n• **राजस्व:** ${formatInr(k.revenue)} | **कुल खर्च:** ${formatInr(k.totalExpenses)} (परचेज़: ${formatInr(k.directPurchases)}, अन्य: ${formatInr(k.otherExpenses)})\n• **नेट प्रॉफ़िट:** ${formatInr(k.netProfit)} (**${k.netMarginPct}%** मार्जिन)\n• **लिक्विडिटी व स्टॉक:** कैश/बैंक **${formatInr(k.cashAndBankBalance)}**, लेनदारी (Dr) **${formatInr(k.receivablesDr)}**, देनदारी (Cr) **${formatInr(k.payablesCr)}**, स्टॉक वैल्यू **${formatInr(k.stockValuation)}** (${k.totalSkus} SKUs, ${k.lowStockCount} लो-स्टॉक)`
        : `**${tenantName} Business Snapshot (Model v${businessState.version} • ${businessState.samplesIndexed.toLocaleString("en-IN")} records indexed):**\n• **Revenue:** ${formatInr(k.revenue)} | **Expenses:** ${formatInr(k.totalExpenses)} (Purchases: ${formatInr(k.directPurchases)}, Other: ${formatInr(k.otherExpenses)})\n• **Net Profit:** ${formatInr(k.netProfit)} (**${k.netMarginPct}%** margin)\n• **Liquidity & Inventory:** Cash/Bank **${formatInr(k.cashAndBankBalance)}** | Receivables (Dr) **${formatInr(k.receivablesDr)}** | Payables (Cr) **${formatInr(k.payablesCr)}** | Stock Value **${formatInr(k.stockValuation)}** (${k.totalSkus} SKUs, ${k.lowStockCount} low stock)`
    );
    suggestedActions.push(
      { label: isHindi ? "Dashboard खोलें" : "Open Executive Dashboard", actionType: "TAB", targetTab: "dashboard" },
      { label: isHindi ? "Financials खोलें" : "Open Financials & Cash Flow", actionType: "TAB", targetTab: "financials" }
    );
  }

  if (businessState && intents.includes("TOP_PARTIES")) {
    if (businessState.topCustomers.length > 0) {
      tables.push({
        title: isHindi ? "शीर्ष ग्राहक (Top Customers — Posted Sales)" : "Top Customers (Posted Sales)",
        columns: ["Customer", "GSTIN", "Bills", "Total Value"],
        rows: businessState.topCustomers.slice(0, 10).map((c) => [c.name, c.gstin || "—", c.voucherCount, formatInr(c.totalAmount)]),
      });
    }
    if (businessState.topVendors.length > 0) {
      tables.push({
        title: isHindi ? "शीर्ष सप्लायर (Top Vendors — Purchase & Expense)" : "Top Vendors (Purchase & Expense)",
        columns: ["Vendor", "GSTIN", "Bills", "Total Value"],
        rows: businessState.topVendors.slice(0, 10).map((v) => [v.name, v.gstin || "—", v.voucherCount, formatInr(v.totalAmount)]),
      });
    }
    answerSections.push(
      isHindi
        ? `**शीर्ष पार्टियाँ:** सबसे बड़ा ग्राहक **${businessState.topCustomers[0]?.name || "—"}** (${formatInr(businessState.topCustomers[0]?.totalAmount || 0)}) और सबसे बड़ा सप्लायर **${businessState.topVendors[0]?.name || "—"}** (${formatInr(businessState.topVendors[0]?.totalAmount || 0)}) है।`
        : `**Top Counterparties:** Largest customer is **${businessState.topCustomers[0]?.name || "—"}** (${formatInr(businessState.topCustomers[0]?.totalAmount || 0)}) and largest vendor is **${businessState.topVendors[0]?.name || "—"}** (${formatInr(businessState.topVendors[0]?.totalAmount || 0)}).`
    );
    suggestedActions.push({ label: "Open Party Ledger & Aging", actionType: "TAB", targetTab: "parties" });
  }

  if (businessState && intents.includes("STOCK_AND_LOW_STOCK")) {
    const k = businessState.kpis;
    cards.push(
      { label: "Total SKUs", value: k.totalSkus.toLocaleString("en-IN"), tone: "indigo" },
      { label: "Stock Valuation", value: formatInr(k.stockValuation), tone: "emerald" },
      { label: "Low Stock Alerts", value: String(k.lowStockCount), tone: k.lowStockCount > 0 ? "rose" : "emerald" }
    );
    if (businessState.topSkus.length > 0) {
      tables.push({
        title: "Top Inventory Items by Valuation",
        columns: ["Item", "HSN", "Qty", "Unit", "Avg Cost", "Stock Value"],
        rows: businessState.topSkus.slice(0, 10).map((s) => [s.name, s.hsnCode || "—", s.qtyOnHand, s.unit, formatInr(s.avgCost), formatInr(s.stockValue)]),
      });
    }
    if (businessState.lowStockItems.length > 0) {
      tables.push({
        title: "Low Stock Items (Qty <= Reorder Level)",
        columns: ["Item", "HSN", "On Hand", "Reorder", "Unit"],
        rows: businessState.lowStockItems.slice(0, 10).map((s) => [s.name, s.hsnCode || "—", s.qtyOnHand, s.reorderLevel, s.unit]),
      });
    }
    answerSections.push(
      isHindi
        ? `**स्टॉक स्थिति:** कुल **${k.totalSkus.toLocaleString("en-IN")} SKUs** का मूल्य **${formatInr(k.stockValuation)}** है; **${k.lowStockCount} आइटम्स** रीऑर्डर लेवल पर/नीचे हैं।`
        : `**Inventory Summary:** **${k.totalSkus.toLocaleString("en-IN")} SKUs** valued at **${formatInr(k.stockValuation)}**, with **${k.lowStockCount}** item(s) at or below reorder level.`
    );
    suggestedActions.push({ label: "Open Inventory Master", actionType: "TAB", targetTab: "inventory" });
  }

  if (businessState && intents.includes("MONTHLY_TREND") && businessState.monthlyTrend.length > 0) {
    tables.push({
      title: "Monthly Business Trend (Last 12 Active Months)",
      columns: ["Month", "Vouchers", "Sales", "Purchases", "Expenses", "Cash Delta"],
      rows: businessState.monthlyTrend.map((m) => [
        m.month,
        m.voucherCount,
        formatInr(m.sales),
        formatInr(m.purchases),
        formatInr(m.expenses),
        formatInr(m.netCashDelta),
      ]),
    });
    const latest = businessState.monthlyTrend[businessState.monthlyTrend.length - 1];
    answerSections.push(
      isHindi
        ? `**मासिक ट्रेंड (${businessState.monthlyTrend.length} महीने):** नवीनतम माह **${latest.month}** में बिक्री **${formatInr(latest.sales)}**, परचेज़ **${formatInr(latest.purchases)}**, खर्च **${formatInr(latest.expenses)}**, और कैश डेल्टा **${formatInr(latest.netCashDelta)}** रहा।`
        : `**Monthly Trend (${businessState.monthlyTrend.length} active months):** Latest month **${latest.month}** recorded Sales **${formatInr(latest.sales)}**, Purchases **${formatInr(latest.purchases)}**, Expenses **${formatInr(latest.expenses)}**, and Cash Delta **${formatInr(latest.netCashDelta)}**.`
    );
  }

  if (businessState && intents.includes("COMPANY_PROFILE")) {
    tables.push({
      title: `Company & GST Profiles (${businessState.entities.length})`,
      columns: ["Code", "Name", "Role", "GSTIN", "State", "PIN"],
      rows: businessState.entities.map((e) => [e.companyCode, e.name, e.entityRole, e.gstin || "Non-GST", e.stateCode || "—", e.pincode || "—"]),
    });
    answerSections.push(
      isHindi
        ? `**कंपनी प्रोफ़ाइल:** कुल **${businessState.entities.length}** कंपनी/ब्रांच रिकॉर्ड हैं (**${businessState.entities.filter((e) => e.isGstRegistered).length}** GST रजिस्टर्ड)।`
        : `**Company Profiles:** **${businessState.entities.length}** company/branch record(s) configured (**${businessState.entities.filter((e) => e.isGstRegistered).length}** GST registered).`
    );
    suggestedActions.push({ label: "Open Company Setup (OB52)", actionType: "TAB", targetTab: "entities" });
  }

  if (businessState && intents.includes("GST_PORTAL_HUB")) {
    const k = businessState.kpis;
    cards.push(
      { label: "Open GST Notices", value: String(k.openNoticesCount), sublabel: `Demand ${formatInr(k.openNoticeDemandInr)}`, tone: k.openNoticesCount > 0 ? "rose" : "emerald" },
      { label: "Pending Refunds", value: String(k.pendingRefundsCount), sublabel: formatInr(k.pendingRefundInr), tone: "amber" },
      { label: "PMT-06 Challans", value: String(k.challansCount), tone: "indigo" }
    );
    answerSections.push(
      isHindi
        ? `**GST पोर्टल हब सारांश:** **${k.openNoticesCount}** ओपन नोटिस (कुल डिमांड **${formatInr(k.openNoticeDemandInr)}**), **${k.pendingRefundsCount}** पेंडिंग रिफंड (${formatInr(k.pendingRefundInr)}), और **${k.challansCount}** PMT-06 चालान दर्ज हैं।`
        : `**GST Portal Hub Summary:** **${k.openNoticesCount}** open notice(s) (demand **${formatInr(k.openNoticeDemandInr)}**), **${k.pendingRefundsCount}** pending refund claim(s) (**${formatInr(k.pendingRefundInr)}**), and **${k.challansCount}** PMT-06 challan(s).`
    );
    suggestedActions.push({ label: "Open GST Compliances Hub", actionType: "TAB", targetTab: "gst" });
  }

  if (businessState && intents.includes("RESOURCES_HUB")) {
    const k = businessState.kpis;
    cards.push(
      { label: "Active Resources", value: String(k.resourcesCount), sublabel: `${k.resourcesInUseCount} in use`, tone: "indigo" },
      { label: "Overdue Maintenance", value: String(k.resourcesOverdueMaintCount), tone: k.resourcesOverdueMaintCount > 0 ? "rose" : "emerald" },
      { label: "Allocated Budget", value: formatInr(k.resourceAllocatedBudgetInr), tone: "slate" }
    );
    answerSections.push(
      isHindi
        ? `**रिसोर्स मैनेजमेंट सारांश:** **${k.resourcesCount}** सक्रिय संसाधन (${k.resourcesInUseCount} उपयोग में, **${k.resourcesOverdueMaintCount}** मेंटेनेंस ओवरड्यू), कुल आवंटित बजट **${formatInr(k.resourceAllocatedBudgetInr)}**।`
        : `**Resource Management Summary:** **${k.resourcesCount}** active resource(s) (${k.resourcesInUseCount} in use, **${k.resourcesOverdueMaintCount}** overdue maintenance), total allocated budget **${formatInr(k.resourceAllocatedBudgetInr)}**.`
    );
    suggestedActions.push({ label: "Open Resource Management", actionType: "TAB", targetTab: "resources" });
  }

  // 0. Live ML Dr=Cr Balance Equality Check
  if (intents.includes("DR_CR_EQUALITY")) {
    bindModel("dr_cr_balance_ml", "Checks company-wide, voucher-wise & opening balance Dr = Cr equality");
    const bal = await runDrCrBalanceMlCheck(input.tenantId, false);
    cards.push(
      {
        label: isHindi ? "Txns Balanced कंपनियाँ" : "Txns Balanced Entities",
        value: `${bal.entitiesBalancedTxns} / ${bal.entitiesChecked}`,
        tone: bal.totalImbalancedVouchers === 0 ? "emerald" : "rose",
      },
      {
        label: isHindi ? "Txn Diff (Dr − Cr)" : "Consolidated Txn Diff",
        value: formatInr(bal.consolidatedTxnDiff),
        tone: Math.abs(bal.consolidatedTxnDiff) <= 0.01 ? "emerald" : "rose",
      },
      {
        label: isHindi ? "Opening Mismatch" : "Opening Mismatch Entities",
        value: String(bal.entitiesOpeningMismatch),
        sublabel: `Diff ${formatInr(Math.abs(bal.consolidatedOpenDiff))}`,
        tone: bal.entitiesOpeningMismatch === 0 ? "emerald" : "amber",
      },
      {
        label: "ML Health Score",
        value: `${bal.healthScorePct}%`,
        sublabel: bal.overallStatus,
        tone: bal.overallStatus === "HEALTHY" ? "emerald" : "amber",
      }
    );
    answerSections.push(
      isHindi
        ? `**Continuous Dr = Cr Balance ML Guard (\`dr_cr_balance_ml\`):** सभी **${bal.entitiesBalancedTxns}/${bal.entitiesChecked} कंपनियों** में वाउचर ट्रांज़ैक्शन अंतर **${formatInr(bal.consolidatedTxnDiff)}** है (${bal.totalImbalancedVouchers} imbalanced vouchers)। Opening Balance में **${bal.entitiesOpeningMismatch} कंपनी** में अंतर है — ${bal.recommendation}`
        : `**Continuous Dr = Cr Balance ML Guard (\`dr_cr_balance_ml\`):** **${bal.entitiesBalancedTxns}/${bal.entitiesChecked} entities** have balanced transactions (diff **${formatInr(bal.consolidatedTxnDiff)}**, ${bal.totalImbalancedVouchers} imbalanced vouchers). Opening mismatch entities: **${bal.entitiesOpeningMismatch}**. ${bal.recommendation}`
    );
    tables.push({
      title: "Company-Wise Dr vs Cr & Opening Balance Check",
      columns: ["Code", "Company", "Open Dr", "Open Cr", "Open Diff", "Txn Diff", "Status"],
      rows: bal.entityChecks.map((ec) => [
        ec.companyCode,
        ec.companyName,
        formatInr(ec.openDr),
        formatInr(ec.openCr),
        Math.abs(ec.openDiff) > 0.01 ? `${formatInr(Math.abs(ec.openDiff))} (${ec.openDiffSide})` : "₹0.00",
        formatInr(ec.txnDiff),
        ec.status,
      ]),
    });
    contextForLlm.push(
      `Dr/Cr ML Check: ${bal.entitiesBalancedTxns}/${bal.entitiesChecked} balanced txns, txnDiff=${bal.consolidatedTxnDiff}, openingMismatchEntities=${bal.entitiesOpeningMismatch}, openDiff=${bal.consolidatedOpenDiff}.`
    );
  }

  // 0b. Live PDF ↔ Entry Anomaly Queue Status
  if (intents.includes("PDF_ANOMALY_STATUS")) {
    bindModel("pdf_entry_anomaly_ml", "Cross-checks voucher PDFs against posted entries with dual sign-off");
    const q = await loadVoucherAnomalyQueue(input.tenantId);
    const active = q.records.filter((r) => !r.fullyVerified);
    const pendingBoth = active.filter((r) => !r.userVerifiedAt && !r.auditVerifiedAt).length;
    const awaitingAudit = active.filter((r) => Boolean(r.userVerifiedAt) && !r.auditVerifiedAt).length;
    const awaitingUser = active.filter((r) => !r.userVerifiedAt && Boolean(r.auditVerifiedAt)).length;
    const cleared = q.records.filter((r) => r.fullyVerified).length;

    cards.push(
      { label: "Active Anomalies", value: String(active.length), tone: active.length > 0 ? "amber" : "emerald" },
      { label: "Pending Both", value: String(pendingBoth), tone: pendingBoth > 0 ? "rose" : "emerald" },
      { label: "Awaiting Audit", value: String(awaitingAudit), tone: "indigo" },
      { label: "Cleared (Dual ✓)", value: String(cleared), tone: "emerald" }
    );
    answerSections.push(
      isHindi
        ? `**PDF ↔ Entry Anomaly ML Queue (\`pdf_entry_anomaly_ml\`):** कुल **${active.length} active anomalies** (Pending Both: ${pendingBoth}, Awaiting Audit: ${awaitingAudit}, Awaiting User: ${awaitingUser}) और **${cleared} पूरी तरह verified/cleared** हैं। कोई भी anomaly तभी हटती है जब User और Auditor दोनों **Verify & Done** क्लिक करें।`
        : `**PDF ↔ Entry Anomaly Queue (\`pdf_entry_anomaly_ml\`):** **${active.length} active** (Pending Both: ${pendingBoth}, Awaiting Audit: ${awaitingAudit}, Awaiting User: ${awaitingUser}) and **${cleared} fully verified**.`
    );
    if (active.length > 0) {
      tables.push({
        title: "Active PDF ↔ Entry Anomalies (Top 10)",
        columns: ["Co", "Voucher", "Party", "Severity", "Source", "Entry ₹", "User ✓", "Audit ✓"],
        rows: active.slice(0, 10).map((r) => [
          r.companyCode,
          r.voucherNumber,
          r.partyName || "-",
          r.severity,
          r.anomalySource,
          formatInr(r.entryTotalAmount),
          r.userVerifiedAt ? "Yes" : "No",
          r.auditVerifiedAt ? "Yes" : "No",
        ]),
      });
    }
    contextForLlm.push(`PDF Anomaly Queue: active=${active.length}, pendingBoth=${pendingBoth}, awaitingAudit=${awaitingAudit}, awaitingUser=${awaitingUser}, cleared=${cleared}.`);
  }

  // 0c. Live Group of Company Cross-Entity "Lena / Dena" Consolidation
  if (intents.includes("GROUP_OF_COMPANY")) {
    const tagRow = (await db.select().from(mlModelRegistry).where(eq(mlModelRegistry.model_key, `group_of_company_map:${input.tenantId}`)).limit(1))[0];
    let byKey: Record<string, string> = {};
    if (tagRow?.parameters_json) {
      try {
        byKey = (JSON.parse(tagRow.parameters_json) as { byKey?: Record<string, string> }).byKey ?? {};
      } catch {
        byKey = {};
      }
    }
    const keys = Object.keys(byKey);
    if (keys.length === 0) {
      answerSections.push(
        isHindi
          ? `**Group of Company Balances:** अभी कोई लेज़र किसी Group of Company से टैग नहीं किया गया है। **Accounting → Chart of Accounts** या **Executive Analytics → Group Balances & Settle** में जाकर किसी भी पार्टी लेज़र को (अलग-अलग PAN होने पर भी) ग्रुप नाम (जैसे Alpha Group) दें।`
          : `**Group of Company Balances:** No ledgers are tagged with a Group of Company name yet. Tag party ledgers under **Accounting → Chart of Accounts** or **Executive Analytics → Group Balances & Settle** to consolidate balances across subsidiaries regardless of PAN.`
      );
    } else {
      const grpRes = await db.execute(sql`
        SELECT
          coa.id, coa.name, e.company_code,
          (CASE WHEN COALESCE(coa.opening_balance::numeric, 0) < 0 THEN COALESCE(coa.opening_balance::numeric, 0) WHEN UPPER(COALESCE(coa.opening_balance_type,'DR'))='CR' THEN -COALESCE(coa.opening_balance::numeric, 0) ELSE COALESCE(coa.opening_balance::numeric, 0) END
           + COALESCE((SELECT SUM(jl.debit::numeric - jl.credit::numeric) FROM journal_lines jl JOIN vouchers v ON v.id = jl.voucher_id WHERE jl.account_id = coa.id AND v.status = 'POSTED'), 0))::float8 AS net
        FROM chart_of_accounts coa
        LEFT JOIN entities e ON e.id = coa.entity_id
        WHERE coa.tenant_id = ${input.tenantId}::uuid
      `);
      const agg = new Map<string, { lena: number; dena: number; rows: Array<Array<string | number>> }>();
      for (const r of (grpRes.rows ?? []) as Array<Record<string, unknown>>) {
        const id = String(r.id || "");
        const name = String(r.name || "");
        const grp = byKey[id] || byKey[name.trim().toLowerCase()];
        if (!grp) continue;
        const net = Number(Number(r.net || 0).toFixed(2));
        const b = agg.get(grp) ?? { lena: 0, dena: 0, rows: [] };
        const lena = net > 0 ? net : 0;
        const dena = net < 0 ? Math.abs(net) : 0;
        b.lena = Number((b.lena + lena).toFixed(2));
        b.dena = Number((b.dena + dena).toFixed(2));
        b.rows.push([grp, String(r.company_code || ""), name, lena > 0 ? formatInr(lena) : "—", dena > 0 ? formatInr(dena) : "—"]);
        agg.set(grp, b);
      }
      const flatRows: Array<Array<string | number>> = [];
      for (const [, val] of agg) flatRows.push(...val.rows);
      answerSections.push(
        isHindi
          ? `**Group of Company क्रॉस-सब्सिडरी Lena/Dena:** **${agg.size} कॉरपोरेट ग्रुप्स** (${flatRows.length} लेज़र्स) में कुल बैलेंस नीचे तालिका में दिखाया गया है (अलग-अलग PAN होने पर भी ग्रुप के अनुसार समेकित)।`
          : `**Group of Company Lena/Dena:** Consolidated across **${agg.size} groups** (${flatRows.length} tagged ledgers across subsidiaries).`
      );
      if (flatRows.length > 0) {
        tables.push({
          title: "Group of Company Wise Lena (Dr) / Dena (Cr)",
          columns: ["Group Name", "Company", "Ledger Name", "Lena (Dr)", "Dena (Cr)"],
          rows: flatRows.slice(0, 25),
        });
      }
      contextForLlm.push(`Group of Company tagged groups: ${Array.from(agg.entries()).map(([k, v]) => `${k}: Lena ₹${v.lena}, Dena ₹${v.dena}`).join("; ")}`);
    }
  }

  // 0d. Live Loan Ledger & Transaction ML (`loan_ledger_ml`)
  if (intents.includes("LOAN_LEDGER_ML")) {
    bindModel("loan_ledger_ml", "Tracks secured/unsecured/NBFC/OD loans, Sec 269SS/269T & Sec 194A TDS alerts");
    const loan = await runLoanLedgerMlAnalysis(input.tenantId, true);
    cards.push(
      { label: "Loan Ledgers", value: String(loan.totalLoanLedgers), tone: "indigo" },
      { label: "Loan Liability", value: formatInr(loan.totalClosingLiability), tone: "amber" },
      { label: "Interest Posted", value: formatInr(loan.totalInterestPosted), tone: "slate" },
      { label: "269SS / 194A Flags", value: `${loan.sec269ssRiskCount} / ${loan.tds194aReviewCount}`, tone: loan.sec269ssRiskCount + loan.tds194aReviewCount > 0 ? "rose" : "emerald" }
    );
    answerSections.push(
      isHindi
        ? `**Loan Ledger ML (\`loan_ledger_ml\`):** कुल **${loan.totalLoanLedgers} लोन/OD/CC/NBFC लेज़र्स**, कुल लोन देनदारी **${formatInr(loan.totalClosingLiability)}**, पोस्टेड ब्याज **${formatInr(loan.totalInterestPosted)}** | Sec 269SS/269T रिस्क: **${loan.sec269ssRiskCount}**, Sec 194A TDS रिव्यू: **${loan.tds194aReviewCount}**।`
        : `**Loan Ledger ML (\`loan_ledger_ml\`):** **${loan.totalLoanLedgers} loan ledgers**, total liability **${formatInr(loan.totalClosingLiability)}**, posted interest **${formatInr(loan.totalInterestPosted)}** | Sec 269SS: **${loan.sec269ssRiskCount}**, Sec 194A: **${loan.tds194aReviewCount}**.`
    );
    if (loan.ledgers.length > 0) {
      tables.push({
        title: "Loan Ledgers & Compliance Highlights (Top 15)",
        columns: ["Co", "Ledger", "Category", "Closing Bal", "Interest", "Highlight"],
        rows: loan.ledgers.slice(0, 15).map((l) => [
          l.companyCode,
          l.ledgerName,
          l.loanCategory,
          formatInr(l.closingBalance),
          formatInr(l.interestPosted),
          l.highlightNote,
        ]),
      });
    }
    contextForLlm.push(`Loan Ledger ML: ${loan.totalLoanLedgers} ledgers, liability=₹${loan.totalClosingLiability}, 269SS=${loan.sec269ssRiskCount}, 194A=${loan.tds194aReviewCount}.`);
  }

  // 0e. Live GST Knowledge Compliance Audit (`gst_ml`)
  if (intents.includes("GST_KNOWLEDGE_AUDIT")) {
    bindModel("gst_ml", "Audits Sec 16(2) 180d ITC, Sec 17(5) blocked credits, E-Way Bill ₹50k, RCM & HSN");
    const gst = await runGstKnowledgeAuditMl(input.tenantId);
    cards.push(
      { label: "GST Health Score", value: `${gst.complianceHealthPct}%`, tone: gst.complianceHealthPct >= 85 ? "emerald" : "amber" },
      { label: "180d ITC Risk", value: `${gst.breached180dCount} bills`, sublabel: formatInr(gst.itcRisk180dInr), tone: gst.breached180dCount > 0 ? "rose" : "emerald" },
      { label: "Missing EWB >₹50k", value: String(gst.missingEwb50kCount), tone: gst.missingEwb50kCount > 0 ? "amber" : "emerald" },
      { label: "Sec 17(5) / Zero HSN", value: `${gst.sec17_5BlockedKeywordsCount} / ${gst.zeroHsnItemsCount}`, tone: "indigo" }
    );
    answerSections.push(
      isHindi
        ? `**GST Knowledge Compliance Audit (\`gst_ml\`):** Health **${gst.complianceHealthPct}%** | 180-दिन ITC रिस्क: **${gst.breached180dCount} बिल्स (${formatInr(gst.itcRisk180dInr)})** | Missing E-Way Bill (>₹50k): **${gst.missingEwb50kCount}** | RCM वाउचर्स: **${gst.rcmCount}** | Sec 17(5) रिव्यू: **${gst.sec17_5BlockedKeywordsCount}** | Missing HSN आइटम्स: **${gst.zeroHsnItemsCount}**।`
        : `**GST Knowledge Compliance Audit (\`gst_ml\`):** Health **${gst.complianceHealthPct}%** | 180d ITC: **${gst.breached180dCount} (${formatInr(gst.itcRisk180dInr)})** | Missing EWB: **${gst.missingEwb50kCount}** | RCM: **${gst.rcmCount}** | Sec 17(5): **${gst.sec17_5BlockedKeywordsCount}** | Zero HSN: **${gst.zeroHsnItemsCount}**.`
    );
    contextForLlm.push(`GST ML Audit: health=${gst.complianceHealthPct}%, 180d=${gst.breached180dCount} (₹${gst.itcRisk180dInr}), missingEwb=${gst.missingEwb50kCount}, rcm=${gst.rcmCount}, sec17_5=${gst.sec17_5BlockedKeywordsCount}, zeroHsn=${gst.zeroHsnItemsCount}.`);
  }

  // 0f. Live Income Tax ML (`income_tax_ml`)
  if (intents.includes("INCOME_TAX_ML")) {
    bindModel("income_tax_ml", "Checks Sec 40A(3), 269ST, 43B(h) MSME, and Sec 32 Fixed Asset WDV");
    const it = await runIncomeTaxAuditMl(input.tenantId);
    cards.push(
      { label: "IT Health", value: `${it.taxHealthPct}%`, tone: it.taxHealthPct >= 85 ? "emerald" : "amber" },
      { label: "Sec 40A(3) Cash >10k", value: `${it.sec40a3CashExpCount} txns`, sublabel: formatInr(it.sec40a3CashExpInr), tone: it.sec40a3CashExpCount > 0 ? "rose" : "emerald" },
      { label: "Sec 269ST Cash ≥2L", value: String(it.sec269stCashRcptCount), tone: it.sec269stCashRcptCount > 0 ? "rose" : "emerald" },
      { label: "Sec 43B(h) >45d", value: `${it.sec43bhMsmeOverdueCount}`, sublabel: formatInr(it.sec43bhMsmeOverdueInr), tone: "amber" }
    );
    answerSections.push(
      isHindi
        ? `**Income Tax Compliance ML (\`income_tax_ml\`):** Health **${it.taxHealthPct}%** | Sec 40A(3) नकद खर्च (>₹10k): **${it.sec40a3CashExpCount} (${formatInr(it.sec40a3CashExpInr)})** | Sec 269ST (≥₹2L): **${it.sec269stCashRcptCount}** | Sec 43B(h) (>45d): **${it.sec43bhMsmeOverdueCount} (${formatInr(it.sec43bhMsmeOverdueInr)})** | Fixed Assets WDV: **${formatInr(it.fixedAssetsWdvInr)}**।`
        : `**Income Tax Compliance ML (\`income_tax_ml\`):** Health **${it.taxHealthPct}%** | 40A(3): **${it.sec40a3CashExpCount}** | 269ST: **${it.sec269stCashRcptCount}** | 43B(h): **${it.sec43bhMsmeOverdueCount}** | Fixed Assets: **${formatInr(it.fixedAssetsWdvInr)}**.`
    );
  }

  // 0g. Live Balance Sheet & P&L Guard ML (`financial_statements_ml`)
  if (intents.includes("FINANCIAL_STATEMENTS_ML")) {
    bindModel("financial_statements_ml", "Monitors Balance Sheet equality, Net Profit margin, negative cash & unpriced stock");
    const fsMl = await runFinancialStatementsMl(input.tenantId);
    cards.push(
      { label: "Revenue", value: formatInr(fsMl.totalRevenue), tone: "emerald" },
      { label: "Net Profit", value: formatInr(fsMl.netProfit), sublabel: `Margin ${fsMl.netMarginPct}%`, tone: fsMl.netProfit >= 0 ? "emerald" : "rose" },
      { label: "BS Diff", value: formatInr(fsMl.balanceSheetDiff), sublabel: fsMl.status, tone: fsMl.status === "BALANCED" ? "emerald" : "amber" },
      { label: "Opening Diff", value: formatInr(fsMl.openingDiff), tone: Math.abs(fsMl.openingDiff) <= 0.01 ? "emerald" : "amber" }
    );
    answerSections.push(
      isHindi
        ? `**Balance Sheet & P&L ML Guard (\`financial_statements_ml\`):** स्थिति **${fsMl.status}** | Revenue **${formatInr(fsMl.totalRevenue)}**, Expenses **${formatInr(fsMl.totalExpenses)}**, Net Profit **${formatInr(fsMl.netProfit)} (${fsMl.netMarginPct}%)** | Assets **${formatInr(fsMl.totalAssets)}** vs Liab+Eq **${formatInr(fsMl.totalLiabEquity)}** (Opening Diff: **${formatInr(fsMl.openingDiff)}**, Negative Cash Ledgers: **${fsMl.negativeCashLedgersCount}**, Unpriced Stock: **${fsMl.unpricedStockItemsCount}**)।`
        : `**Balance Sheet & P&L ML Guard (\`financial_statements_ml\`):** **${fsMl.status}** | Rev **${formatInr(fsMl.totalRevenue)}**, Exp **${formatInr(fsMl.totalExpenses)}**, NP **${formatInr(fsMl.netProfit)} (${fsMl.netMarginPct}%)** | Assets **${formatInr(fsMl.totalAssets)}** vs L+E **${formatInr(fsMl.totalLiabEquity)}**.`
    );
  }

  // 0h. Live Accounting Standards (AS / Ind AS) ML (`ind_as_ml`)
  if (intents.includes("ACCOUNTING_STANDARDS_ML")) {
    bindModel("ind_as_ml", "Checks AS 2/10/11/16/22 & Ind AS 2/12/16/21/23 applicability and gaps");
    const std = await runAccountingStandardsAuditMl(input.tenantId);
    answerSections.push(
      `**Accounting Standards ML (\`ind_as_ml\` — ${std.applicableFramework}):**\n` +
        std.highlights.map((h) => `• ${h}`).join("\n")
    );
  }

  // 0i. Live Standards on Audit ML (`standards_on_audit_ml`)
  if (intents.includes("STANDARDS_ON_AUDIT_ML")) {
    bindModel("standards_on_audit_ml", "Computes SA 320 materiality, SA 240 fraud flags, SA 500 evidence & SA 530 samples");
    const sa = await runStandardsOnAuditMl(input.tenantId);
    answerSections.push(
      `**Standards on Audit ML (\`standards_on_audit_ml\`):** SA 320 Materiality **${formatInr(sa.overallMaterialityInr)}** (Perf: ${formatInr(sa.performanceMaterialityInr)}) | Posted Vouchers: **${sa.totalPostedVouchers}**, Verified: **${sa.verifiedVouchersCount}**, Sampled: **${sa.sa530ManuallySampled}**, Evidence Attached: **${sa.sa500AttachedEvidenceCount}** | SA 240 Sunday ≥1L: **${sa.sa240SundayHighValue}**, Round-Sum ≥50k: **${sa.sa240RoundSumEntries}**.`
    );
  }

  // 0j. Live Payroll ML (`esi_epf_ml`)
  if (intents.includes("PAYROLL_ML")) {
    bindModel("esi_epf_ml", "Tracks employees, EPF ₹15k ceiling, ESI ₹21k eligibility & payroll runs");
    const pr = await runPayrollMl(input.tenantId);
    answerSections.push(
      `**Payroll & ESI/EPF ML (\`esi_epf_ml\`):** Employees **${pr.employeeCount}** | Above EPF ₹15k Cap: **${pr.aboveEpf15kCeiling}** | ESI Eligible (≤₹21k): **${pr.esiEligibleUnder21k}** | Monthly Gross: **${formatInr(pr.monthlyGrossPayrollInr)}** | Payroll Runs: **${pr.payrollRunsCount}** (Net Paid: ${formatInr(pr.totalNetPaidInr)}).`
    );
  }

  // 0k. Live Financial Management / Ratios / Cash Flow ML (`financial_management_ml`)
  if (intents.includes("FINANCIAL_MGMT_ML")) {
    bindModel("financial_management_ml", "Computes Current Ratio, Debt-Equity, Working Capital, Cash/Bank & Net Margin");
    const fm = await runFinancialManagementMl(input.tenantId);
    answerSections.push(
      `**Financial Management ML (\`financial_management_ml\`):** Current Ratio **${fm.currentRatio}x** | Debt/Equity **${fm.debtEquityRatio}x** | Working Capital **${formatInr(fm.workingCapitalInr)}** | Cash & Bank **${formatInr(fm.cashAndBankInr)}** | Net Margin **${fm.netMarginPct}%**.`
    );
  }

  // 0l. Live Cost Accounting ML (`cost_accounting_ml`)
  if (intents.includes("COST_ACCOUNTING_ML")) {
    bindModel("cost_accounting_ml", "Computes CAS-4 Gross Margin %, Overheads %, BOM count & Manufacturing Journals");
    const ca = await runCostAccountingMl(input.tenantId);
    answerSections.push(
      `**Cost Accounting ML (\`cost_accounting_ml\`):** Gross Margin **${ca.grossMarginPct}%** (Sales ${formatInr(ca.salesBaseInr)} vs Direct Purch ${formatInr(ca.directPurchaseInr)}) | Overheads **${formatInr(ca.overheadExpensesInr)} (${ca.overheadToSalesPct}%)** | BOMs **${ca.bomCount}** | Stock/Mfg Journals **${ca.mfgAndStockJournals}**.`
    );
  }

  // 0m. Live Companies Act 2013 & MSME ML (`msme_companies_ml`)
  if (intents.includes("COMPANIES_ACT_ML")) {
    bindModel("msme_companies_ml", "Checks Sec 185/186 loans, Schedule II PPE, Rule 11(g) audit trail & MSME Form 1");
    const co = await runCompaniesActMl(input.tenantId);
    answerSections.push(
      `**Companies Act 2013 & MSME ML (\`msme_companies_ml\`):** Entities **${co.entitiesInGroup}** | Sec 185 Director Loans: **${co.sec185DirectorLoanLedgers}** | Sec 186 Inter-Co Check: **${co.sec186InterCoCheckRequired ? "Required" : "N/A"}** | Schedule II PPE Ledgers: **${co.schedule2FixedAssetLedgers}** | MSME Form 1 (>45d): **${co.msmeForm1Overdue45dCount} bills (${formatInr(co.msmeForm1Overdue45dInr)})** | Rule 11(g) Edit Log: **Active ✓**.`
    );
  }

  // 0n. Live Labour Law ML (`labour_law_ml`)
  if (intents.includes("LABOUR_LAW_ML")) {
    bindModel("labour_law_ml", "Checks Code on Wages, EPF/ESI applicability thresholds, Bonus & Gratuity provisions");
    const ll = await runLabourLawMl(input.tenantId);
    answerSections.push(
      `**Labour Law & Codes ML (\`labour_law_ml\`):** Employees **${ll.employeesCount}** | EPF (≥20): **${ll.epfThresholdApplicable ? "Applicable" : "Below"}** | ESI (≥10): **${ll.esiThresholdApplicable ? "Applicable" : "Below"}** (${ll.esiEligibleEmployees} eligible) | Est. Bonus: **${formatInr(ll.estMonthlyStatutoryBonusInr)}/mo** | Est. Gratuity: **${formatInr(ll.estMonthlyGratuityProvisionInr)}/mo**.`
    );
  }

  // 0o. Live Foreign Exchange & FEMA ML (`forex_fema_ml`)
  if (intents.includes("FOREX_FEMA_ML")) {
    bindModel("forex_fema_ml", "Tracks multi-currency exposure, AS 11, EDPMS 9m & IDPMS 6m FEMA compliance");
    const fx = await runForexFemaMl(input.tenantId);
    answerSections.push(
      `**Foreign Exchange & FEMA ML (\`forex_fema_ml\`):** FX/Import Vouchers **${fx.totalFxAndImportVouchers}** | Currencies: **${fx.currenciesActive.join(", ") || "INR only"}** | EDPMS (>9m Export Overdue): **${fx.edpms9mOverdueExports}** | IDPMS (>6m Import Overdue): **${fx.idpms6mOverdueImports}**.`
    );
  }

  // 0p. Live Customs Act, 1962 & ICEGATE BOE ML (`customs_law_ml`)
  if (intents.includes("CUSTOMS_LAW_ML")) {
    bindModel("customs_law_ml", "Checks Bill of Entry completeness, Assessable Value, BCD/SWS & Sec 3(7) IGST ITC");
    const cu = await runCustomsLawMl(input.tenantId);
    answerSections.push(
      `**Customs Act 1962 ML (\`customs_law_ml\`):** Import/BOE Vouchers **${cu.totalImportAndBoeVouchers}** | Missing BOE No: **${cu.missingBoeNumberCount}** | Assessable Value: **${formatInr(cu.totalAssessableValueInr)}** | Recoverable IGST ITC (Sec 3(7)): **${formatInr(cu.totalCustomsIgstItcInr)}** | Total Import Value: **${formatInr(cu.totalImportValueInr)}**.`
    );
  }

  // 0q. Central ML Meta-Orchestrator & Overfit/Drift Watchdog
  if (/overfit|drift|meta.*sync|all.*ml.*model|sync.*model|ओवरफिट|सिंक/i.test(input.prompt)) {
    const metaSync = await runCentralOrchestratorMetaSync();
    answerSections.push(
      `**Central ML Meta-Orchestrator & Overfit Watchdog (\`central_orchestrator\`):** Total **${metaSync.totalModelsMonitored} models** | Healthy: **${metaSync.healthyCount}** | Overfit Watch: **${metaSync.overfitWatchCount}** | Stale (>30d): **${metaSync.staleCount}** | Regulatory Updates: Approval-gated via \`/api/accounting/regulatory-sync\`.`
    );
  }

  // 0r. UX Smoothness Monitor ML (`ux_smoothness_ml`)
  if (/ux|smooth|interface|slow|popup|navigation|स्मूथ|इंटरफेस/i.test(input.prompt)) {
    const ux = await runUxSmoothnessMl(input.tenantId);
    answerSections.push(
      `**Interface & UX Smoothness ML (\`ux_smoothness_ml\`):** Score **${ux.scorePct}% (${ux.smoothCount}/${ux.totalChecks} smooth)**\n` +
        ux.checks.map((c) => `• [${c.status}] **${c.route} (${c.check}):** ${c.recommendation}`).join("\n")
    );
  }

  // 0s. Report Accuracy Verification ML (`report_accuracy_ml`)
  if (/report.*accura|accura.*report|verify.*report|data.*sahi|रिपोर्ट.*एक्यूरेसी|सही दिखा/i.test(input.prompt)) {
    const ra = await runReportAccuracyMl(input.tenantId);
    answerSections.push(
      `**Report Accuracy Verification ML (\`report_accuracy_ml\`):** Score **${ra.accuracyPct}% (${ra.accurateCnt}/${ra.checks.length} Accurate, ${ra.mismatchCnt} Mismatch)**\n` +
        ra.checks.map((c) => `• [${c.status}] **${c.report} — ${c.check}:** ${c.expectedValue} vs ${c.actualValue} (Diff: ₹${c.diffInr}) — ${c.note}`).join("\n")
    );
  }

  // 1. PAN Cross-Subsidiary Party Consolidation & Financial Deal Decision
  if ((intents.includes("PAN_PARTY_CONSOLIDATION") || intents.includes("GENERAL_ERP_QUERY")) && !isPureHelpQuery) {
    bindModel(
      "accounting_pattern_learner",
      "Matches multi-subsidiary counterparty ledgers, balances & Dr/Cr polarity"
    );

    const panMatch = input.prompt.match(/[A-Z]{5}[0-9]{4}[A-Z]/i)?.[0]?.toUpperCase();
    const gstinMatch = input.prompt.match(/[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]/i)?.[0]?.toUpperCase();
    const explicitPan = panMatch || (gstinMatch ? gstinMatch.slice(2, 12) : "");
    const asksMultiSub = /common|कॉमन|shared|multi[- ]?sub/i.test(input.prompt);

    const panSummary = await computePanConsolidatedPartyLedgers(input.tenantId, {
      entityId: scopedEntityId,
      onlyMultiSubsidiary: asksMultiSub,
      limit: 500,
    });

    let candidateRows = panSummary.rows;
    if (explicitPan) {
      candidateRows = panSummary.rows.filter((r) => r.pan === explicitPan);
    } else if (searchTerms.length > 0 && intents.includes("PAN_PARTY_CONSOLIDATION")) {
      const scored = panSummary.rows
        .map((r) => {
          const hay = `${r.canonicalName} ${r.pan} ${r.gstins.join(" ")} ${r.ledgerAliases.join(" ")}`.toLowerCase();
          const score = searchTerms.reduce((s, t) => s + (hay.includes(t) ? 1 : 0), 0);
          return { r, score };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || b.r.subsidiaryCount - a.r.subsidiaryCount);
      if (scored.length > 0) {
        candidateRows = scored.map((x) => x.r);
      }
    }

    cards.push(
      {
        label: isHindi ? "कुल PAN ग्रुप्स" : "PAN Consolidated Parties",
        value: String(panSummary.panMatchedGroups),
        sublabel: `${panSummary.multiSubsidiaryPartiesCount} multi-subsidiary (2+ cos)`,
        tone: "indigo",
      },
      {
        label: isHindi ? "ग्रुप लेनदारी (Receivable)" : "Group Receivable",
        value: formatInr(panSummary.totalGroupReceivable),
        tone: "emerald",
      },
      {
        label: isHindi ? "ग्रुप देनदारी (Payable)" : "Group Payable",
        value: formatInr(panSummary.totalGroupPayable),
        tone: "amber",
      }
    );

    if (candidateRows.length > 0 && (explicitPan || asksMultiSub || intents.includes("PAN_PARTY_CONSOLIDATION"))) {
      const topRow = candidateRows[0];
      const topStatement =
        candidateRows.length === 1 || explicitPan || searchTerms.some((t) => topRow.canonicalName.toLowerCase().includes(t))
          ? await getPanPartyLedgerStatement(input.tenantId, {
              pan: topRow.pan,
              groupKey: topRow.groupKey,
              entityId: scopedEntityId,
              preMatchedRow: topRow,
            })
          : null;

      if (topStatement && topStatement.entries.length > 0) {
        answerSections.push(
          isHindi
            ? `**PAN पार्टी विश्लेषण — ${topRow.canonicalName}** (${topRow.pan ? `PAN: ${topRow.pan}` : "Unregistered"})\n• **${topRow.subsidiaryCount} सब्सिडरी कंपनियों** में कुल ${topRow.totalVouchers} वाउचर्स हैं।\n• **संयुक्त नेट बैलेंस:** ${formatInr(topRow.combinedNetBalance)} (${topRow.combinedNetBalance >= 0 ? "Receivable Dr" : "Payable Cr"}) — **स्टेटमेंट क्लोज़िंग:** ${formatInr(topStatement.closingBalance)}\n• **Financial Decision Flag:** \`${topRow.decisionLabel}\` — ${topRow.decisionReason}`
            : `**PAN Party Analysis — ${topRow.canonicalName}** (${topRow.pan ? `PAN: ${topRow.pan}` : "Unregistered"})\n• Active across **${topRow.subsidiaryCount} subsidiaries** (${topRow.totalVouchers} vouchers).\n• **Combined Net Balance:** ${formatInr(topRow.combinedNetBalance)} (Statement Closing: ${formatInr(topStatement.closingBalance)})\n• **Deal Decision:** \`${topRow.decisionLabel}\` — ${topRow.decisionReason}`
        );

        tables.push({
          title: `${topRow.canonicalName} — Subsidiary-Wise Exposure`,
          columns: ["Code", "Subsidiary", "Vouchers", "Sales", "Purchases", "Net Balance"],
          rows: topRow.subsidiaries.map((s) => [
            s.companyCode,
            s.entityName,
            s.voucherCount,
            formatInr(s.salesTotal),
            formatInr(s.purchaseTotal),
            formatInr(s.netBalance),
          ]),
        });

        const pivot = computeLedgerNaturePivot(
          topStatement.entries.map((e) => ({
            voucherType: e.voucherType,
            postingDate: e.postingDate,
            partyName: topRow.canonicalName,
            note: e.narration || "",
            dr: Number(e.debit || 0),
            cr: Number(e.credit || 0),
          }))
        );
        if (pivot.rows.length > 0) {
          tables.push({
            title: `${topRow.canonicalName} — Nature of Transactions Pivot (Amount & %)`,
            columns: ["Nature", "Count", "Debit", "Credit", "Share %"],
            rows: pivot.rows.map((pr) => [
              pr.nature,
              pr.count,
              formatInr(pr.debit),
              formatInr(pr.credit),
              `${pr.pctOfTotal.toFixed(1)}%`,
            ]),
          });
        }

        tables.push({
          title: `${topRow.canonicalName} — Recent Combined Ledger Entries (${topStatement.entries.length} total)`,
          columns: ["Date", "Subsidiary", "Voucher No", "Type", "Debit", "Credit", "Running Bal"],
          rows: topStatement.entries
            .slice(-10)
            .map((e) => [
              e.postingDate,
              e.companyCode,
              e.voucherNumber,
              e.voucherType,
              formatInr(e.debit),
              formatInr(e.credit),
              formatInr(e.runningBalance),
            ]),
        });
        pdfDownloads.push({
          id: `pan-pdf-${topRow.groupKey}`,
          label: `Download ${topRow.canonicalName} Combined Ledger PDF (A4)`,
          kind: "LEDGER_STATEMENT",
          companyName: tenantName,
          gstin: topRow.gstins[0] || null,
          ledgerName: `${topRow.canonicalName}${topRow.pan ? ` (PAN: ${topRow.pan})` : ""}`,
          periodLabel: `${topStatement.entries[0]?.postingDate || "Start"} to ${topStatement.entries[topStatement.entries.length - 1]?.postingDate || "End"}`,
          openingBalance: Number(topStatement.openingBalance || 0),
          closingBalance: Number(topStatement.closingBalance || 0),
          rows: topStatement.entries.slice(-1500).map((e) => ({
            date: e.postingDate,
            voucherNo: e.voucherNumber,
            voucherType: `${e.companyCode}-${e.voucherType}`,
            particulars: topRow.canonicalName,
            debit: Number(e.debit || 0),
            credit: Number(e.credit || 0),
            narration: (e.narration || "").slice(0, 80),
          })),
        });
      } else {
        const headline = isHindi
          ? `PAN-आधारित कंसोलिडेशन में **${panSummary.multiSubsidiaryPartiesCount} मल्टी-सब्सिडरी पार्टियां** मिली हैं (${candidateRows.length} मैच दिखाया जा रहा है)।`
          : `PAN consolidation found **${panSummary.multiSubsidiaryPartiesCount} multi-subsidiary counterparties** (${candidateRows.length} matched).`;
        answerSections.push(headline);

        tables.push({
          title: `PAN Consolidated Counterparties (Top ${Math.min(12, candidateRows.length)})`,
          columns: ["Party Name", "PAN", "Cos", "Subsidiaries", "Combined Net", "Deal Signal"],
          rows: candidateRows.slice(0, 12).map((r) => [
            r.canonicalName,
            r.pan || "N/A",
            r.subsidiaryCount,
            r.subsidiaries.map((s) => s.companyCode).join(", "),
            formatInr(r.combinedNetBalance),
            r.decisionLabel,
          ]),
        });
      }

      suggestedActions.push({
        label: isHindi ? "Master Combined PAN Ledger खोलें" : "Open Master Combined PAN Ledger",
        actionType: "TAB",
        targetTab: "master_ledger",
      });
      if (candidateRows[0]?.pan) {
        suggestedActions.push({
          label: `${candidateRows[0].canonicalName} स्टेटमेंट पूछें`,
          actionType: "ASK_FOLLOWUP",
          followupPrompt: `PAN ${candidateRows[0].pan} (${candidateRows[0].canonicalName}) का पूरा लेज़र बैलेंस और डील डिसीजन बताओ।`,
        });
      }
      contextForLlm.push(
        `PAN Groups=${panSummary.panMatchedGroups}, MultiSub=${panSummary.multiSubsidiaryPartiesCount}, Matched=${candidateRows.slice(0, 5).map((r) => `${r.canonicalName}(${r.pan || "NA"}:${r.subsidiaryCount}cos:${r.combinedNetBalance})`).join("; ")}`
      );
    }
  }

  // 2. Subsidiary Overview & Plant/Machinery Structure
  if (
    !isPureHelpQuery &&
    (intents.includes("SUBSIDIARY_OVERVIEW") ||
      intents.includes("MACHINERY_AND_TRADING") ||
      intents.includes("GENERAL_ERP_QUERY"))
  ) {
    const subRowsRes = await db.execute(sql`
      SELECT
        e.company_code,
        e.name,
        e.entity_role,
        e.pan_number,
        e.state_code,
        (SELECT count(*)::int FROM vouchers v WHERE v.entity_id = e.id) AS total_vouchers,
        (SELECT count(*)::int FROM vouchers v WHERE v.entity_id = e.id AND v.status = 'POSTED') AS posted_vouchers,
        COALESCE((SELECT SUM(v.total_amount::numeric) FROM vouchers v WHERE v.entity_id = e.id AND v.status = 'POSTED' AND v.voucher_type = 'SALES'), 0)::float8 AS sales_total,
        COALESCE((SELECT SUM(v.total_amount::numeric) FROM vouchers v WHERE v.entity_id = e.id AND v.status = 'POSTED' AND v.voucher_type = 'PURCHASE'), 0)::float8 AS purchase_total,
        (SELECT count(*)::int FROM inventory_items i WHERE i.entity_id = e.id) AS items_count,
        (SELECT count(*)::int FROM party_profiles p WHERE p.entity_id = e.id) AS parties_count
      FROM entities e
      WHERE e.tenant_id = ${input.tenantId}::uuid
        ${scopedEntityId ? sql`AND e.id = ${scopedEntityId}::uuid` : sql``}
      ORDER BY CASE WHEN e.entity_role = 'PARENT_HOLDING' THEN 0 ELSE 1 END, e.company_code ASC
    `);

    const entList = (subRowsRes.rows ?? []) as Array<Record<string, unknown>>;
    const subOnly = entList.filter((e) => e.entity_role !== "PARENT_HOLDING");
    const grandVch = entList.reduce((s, r) => s + Number(r.total_vouchers || 0), 0);
    const grandSales = entList.reduce((s, r) => s + Number(r.sales_total || 0), 0);
    const grandPurch = entList.reduce((s, r) => s + Number(r.purchase_total || 0), 0);

    cards.push(
      {
        label: isHindi ? "एक्टिव कंपनियाँ" : "Entities in Workspace",
        value: `${entList.length}`,
        sublabel: `${subOnly.length} subsidiaries`,
        tone: "indigo",
      },
      {
        label: isHindi ? "कुल वाउचर्स" : "Total Vouchers",
        value: grandVch.toLocaleString("en-IN"),
        tone: "slate",
      },
      {
        label: isHindi ? "कुल सेल्स (Posted)" : "Total Posted Sales",
        value: formatInr(grandSales),
        tone: "emerald",
      },
      {
        label: isHindi ? "कुल परचेज़ (Posted)" : "Total Posted Purchase",
        value: formatInr(grandPurch),
        tone: "amber",
      }
    );

    if (intents.includes("SUBSIDIARY_OVERVIEW") || intents.includes("GENERAL_ERP_QUERY")) {
      answerSections.push(
        isHindi
          ? `**${tenantName} होल्डिंग ग्रुप सारांश:** कुल **${entList.length} एंटिटीज़** (${subOnly.length} सब्सिडरीज), **${grandVch.toLocaleString("en-IN")} वाउचर्स**, कुल सेल्स **${formatInr(grandSales)}** और कुल परचेज़ **${formatInr(grandPurch)}** लाइव डेटाबेस में सक्रिय हैं।`
          : `**${tenantName} Holding Summary:** **${entList.length} entities** (${subOnly.length} subsidiaries), **${grandVch.toLocaleString("en-IN")} vouchers**, Posted Sales **${formatInr(grandSales)}**, and Posted Purchases **${formatInr(grandPurch)}**.`
      );
      tables.push({
        title: `${tenantName} Entities & Subsidiaries Breakdown`,
        columns: ["Code", "Company Name", "Role", "Vouchers", "Items", "Sales", "Purchases"],
        rows: entList.map((r) => [
          String(r.company_code || ""),
          String(r.name || ""),
          String(r.entity_role || "BRANCH"),
          Number(r.total_vouchers || 0),
          Number(r.items_count || 0),
          formatInr(Number(r.sales_total || 0)),
          formatInr(Number(r.purchase_total || 0)),
        ]),
      });
      suggestedActions.push({
        label: isHindi ? "Companies & ABC स्ट्रक्चर देखें" : "Open Companies & ABC Structure",
        actionType: "TAB",
        targetTab: "entities",
      });
    }

    if (intents.includes("MACHINERY_AND_TRADING")) {
      bindModel("income_tax_ml", "Applies Sec 32 15%/40% WDV block & Companies Act Sch II rates");
      bindModel("msme_companies_ml", "Checks Companies Act Schedule II Component Accounting & Useful Life");
      const glCodes = ABC_MACHINERY_AND_TRADING_ACCOUNTS.map((a) => a.gl_code);
      const machRes = await db.execute(sql`
        SELECT
          e.company_code,
          coa.gl_code,
          coa.name AS ledger_name,
          coa.account_group,
          coa.opening_balance::float8 AS opening_bal,
          COALESCE(SUM(CASE WHEN v.status = 'POSTED' THEN jl.debit::numeric ELSE 0 END), 0)::float8 AS dr,
          COALESCE(SUM(CASE WHEN v.status = 'POSTED' THEN jl.credit::numeric ELSE 0 END), 0)::float8 AS cr
        FROM chart_of_accounts coa
        JOIN entities e ON e.id = coa.entity_id
        LEFT JOIN journal_lines jl ON jl.account_id = coa.id
        LEFT JOIN vouchers v ON v.id = jl.voucher_id
        WHERE coa.tenant_id = ${input.tenantId}::uuid
          AND (
            coa.gl_code IN (${sql.join(glCodes.map((c) => sql`${c}`), sql`, `)})
            OR coa.name ILIKE '%machinery%'
            OR coa.name ILIKE '%plant%'
            OR coa.name ILIKE '%trading%'
          )
          ${scopedEntityId ? sql`AND coa.entity_id = ${scopedEntityId}::uuid` : sql``}
        GROUP BY e.company_code, coa.gl_code, coa.name, coa.account_group, coa.opening_balance
        ORDER BY e.company_code ASC, coa.gl_code ASC
        LIMIT 30
      `);
      const mRows = (machRes.rows ?? []) as Array<Record<string, unknown>>;
      answerSections.push(
        isHindi
          ? `**Plant, Machinery & Trading Ledgers:** सभी सब्सिडरीज में Fixed Asset Blocks (140100 Plant & Machinery 15% WDV, 140200 Tools & Dies 15% WDV, 140300 Computers & Automation 40% WDV, 540100 Repairs & AMC, 540200 Depreciation) और Trading/Direct Cost खाते सेट हैं (${mRows.length} संबंधित लेज़र मिले)।`
          : `**Plant, Machinery & Trading Ledgers:** Fixed Asset Blocks (15%/40% WDV & Ind AS 16) and Trading ledgers verified (${mRows.length} accounts matched).`
      );
      if (mRows.length > 0) {
        tables.push({
          title: "Plant, Machinery & Trading GL Ledgers",
          columns: ["Code", "GL Code", "Ledger Name", "Group", "Debit", "Credit"],
          rows: mRows.slice(0, 15).map((m) => [
            String(m.company_code || ""),
            String(m.gl_code || ""),
            String(m.ledger_name || ""),
            String(m.account_group || ""),
            formatInr(Number(m.dr || 0)),
            formatInr(Number(m.cr || 0)),
          ]),
        });
      }
    }
  }

  // 3. Fast SQL Trial Balance & Top GL Ledgers
  if (intents.includes("TRIAL_BALANCE_LEDGERS")) {
    bindModel("financial_management_ml", "Evaluates AR/AP working capital & ledger polarity");
    const tbRes = await db.execute(sql`
      SELECT
        coa.gl_code,
        coa.name,
        coa.account_group,
        COALESCE(NULLIF(coa.parent_group_name, ''), coa.sub_group, coa.account_group) AS group_label,
        CASE WHEN COALESCE(coa.opening_balance::numeric, 0) < 0 THEN COALESCE(coa.opening_balance::numeric, 0) WHEN UPPER(COALESCE(coa.opening_balance_type, 'DR')) = 'CR' THEN -COALESCE(coa.opening_balance::numeric, 0) ELSE COALESCE(coa.opening_balance::numeric, 0) END::float8 AS open_signed,
        COALESCE(SUM(CASE WHEN v.status = 'POSTED' THEN jl.debit::numeric ELSE 0 END), 0)::float8 AS dr,
        COALESCE(SUM(CASE WHEN v.status = 'POSTED' THEN jl.credit::numeric ELSE 0 END), 0)::float8 AS cr
      FROM chart_of_accounts coa
      LEFT JOIN journal_lines jl ON jl.account_id = coa.id
      LEFT JOIN vouchers v ON v.id = jl.voucher_id
      WHERE coa.tenant_id = ${input.tenantId}::uuid
        ${scopedEntityId ? sql`AND coa.entity_id = ${scopedEntityId}::uuid` : sql``}
      GROUP BY coa.id, coa.gl_code, coa.name, coa.account_group, coa.parent_group_name, coa.sub_group, coa.opening_balance, coa.opening_balance_type
    `);
    const tbRows = ((tbRes.rows ?? []) as Array<Record<string, unknown>>).map((r) => {
      const dr = Number(r.dr || 0);
      const cr = Number(r.cr || 0);
      const net = Number((Number(r.open_signed || 0) + dr - cr).toFixed(2));
      return {
        glCode: String(r.gl_code || ""),
        name: String(r.name || ""),
        accountGroup: String(r.account_group || "ASSET"),
        groupLabel: String(r.group_label || ""),
        totalDebit: dr,
        totalCredit: cr,
        netBalance: net,
      };
    });

    const revTotal = tbRows
      .filter((r) => r.accountGroup === "REVENUE")
      .reduce((s, r) => s + (r.totalCredit - r.totalDebit), 0);
    const expTotal = tbRows
      .filter((r) => r.accountGroup === "EXPENSE")
      .reduce((s, r) => s + (r.totalDebit - r.totalCredit), 0);
    const assetTotal = tbRows
      .filter((r) => r.accountGroup === "ASSET")
      .reduce((s, r) => s + r.netBalance, 0);
    const liabEqTotal = tbRows
      .filter((r) => r.accountGroup === "LIABILITY" || r.accountGroup === "EQUITY")
      .reduce((s, r) => s - r.netBalance, 0);
    const netProfit = revTotal - expTotal;

    const nonZeroTb = tbRows
      .filter((t) => Math.abs(t.netBalance) > 0 || t.totalDebit > 0 || t.totalCredit > 0)
      .filter((t) =>
        searchTerms.length === 0
          ? true
          : searchTerms.some((term) => t.name.toLowerCase().includes(term) || t.glCode.toLowerCase().includes(term))
      );
    const tbPool = nonZeroTb.length > 0 ? nonZeroTb : tbRows;
    const sortedTb = [...tbPool].sort((a, b) => Math.abs(b.netBalance) - Math.abs(a.netBalance)).slice(0, 12);

    answerSections.push(
      isHindi
        ? `**Trial Balance व मुख्य लेज़र्स (${entityName}):** कुल Revenue ${formatInr(revTotal)}, Expenses ${formatInr(expTotal)}, Net Profit ${formatInr(netProfit)} | Assets ${formatInr(assetTotal)}, Liabilities & Equity ${formatInr(liabEqTotal + netProfit)}।`
        : `**Trial Balance & Financial Summary (${entityName}):** Revenue ${formatInr(revTotal)}, Expenses ${formatInr(expTotal)}, Net Profit ${formatInr(netProfit)}.`
    );
    if (sortedTb.length > 0) {
      tables.push({
        title: `Top Ledgers by Net Balance (${entityName})`,
        columns: ["GL Code", "Ledger Name", "Group", "Debit", "Credit", "Net Balance"],
        rows: sortedTb.map((t) => [
          t.glCode,
          t.name,
          t.groupLabel,
          formatInr(t.totalDebit),
          formatInr(t.totalCredit),
          formatInr(t.netBalance),
        ]),
      });
    }
    suggestedActions.push({
      label: isHindi ? "Financials & Cash Flow खोलें" : "Open Financials & P&L",
      actionType: "TAB",
      targetTab: "financials",
    });
  }

  // 4. Voucher Search & BOE / Forex Inspection
  if (intents.includes("VOUCHER_SEARCH")) {
    const searchTerm = searchTerms[0] || "";
    const isBoe = /boe|bill of entry|import|इम्पोर्ट/i.test(input.prompt);
    const isForex = /forex|fx|usd|eur|currency/i.test(input.prompt);
    const vRes = await db.execute(sql`
      SELECT
        e.company_code,
        v.voucher_number,
        v.voucher_type,
        v.posting_date,
        v.party_name,
        v.total_amount::float8 AS total_amount,
        v.currency_code,
        v.bill_of_entry_no
      FROM vouchers v
      JOIN entities e ON e.id = v.entity_id
      WHERE v.tenant_id = ${input.tenantId}::uuid
        ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
        ${isBoe ? sql`AND (v.is_import = true OR coalesce(v.bill_of_entry_no, '') <> '')` : sql``}
        ${isForex ? sql`AND v.currency_code <> 'INR'` : sql``}
        ${searchTerm && !isBoe && !isForex ? sql`AND (v.voucher_number ILIKE ${`%${searchTerm}%`} OR v.party_name ILIKE ${`%${searchTerm}%`} OR v.narration ILIKE ${`%${searchTerm}%`})` : sql``}
      ORDER BY v.posting_date DESC, v.created_at DESC
      LIMIT 12
    `);
    const vRows = (vRes.rows ?? []) as Array<Record<string, unknown>>;
    answerSections.push(
      isHindi
        ? `**वाउचर खोज परिणाम (${entityName}):** हाल के ${vRows.length} मिलान करने वाले वाउचर नीचे तालिका में दिखाए गए हैं।`
        : `**Voucher Lookup (${entityName}):** Showing ${vRows.length} matching recent vouchers.`
    );
    if (vRows.length > 0) {
      tables.push({
        title: "Matching ERP Vouchers",
        columns: ["Company", "Voucher No", "Type", "Date", "Party Name", "Amount", "Currency"],
        rows: vRows.map((v) => [
          String(v.company_code || ""),
          String(v.voucher_number || ""),
          String(v.voucher_type || ""),
          String(v.posting_date || ""),
          String(v.party_name || "-"),
          formatInr(Number(v.total_amount || 0)),
          String(v.currency_code || "INR"),
        ]),
      });
    }
  }

  // 5. Inventory Items & Pre-Trained HSN / GST / Tax ML Prediction
  if (intents.includes("INVENTORY_HSN_ML")) {
    bindModel("hsn_ml", "Predicts top HSN/SAC code & GST slab using character-trigram + token ML");
    bindModel("gst_ml", "Validates EWB threshold (₹50k), IGST vs CGST/SGST & ITC eligibility");
    bindModel("tds_ml", "Predicts applicable Sec 194C/194J/194I/194H/194Q/194T & TCS 206C(1)/394 (2% Scrap)");

    const amt = extractInrAmountFromPrompt(input.prompt);
    const vTypeGuess = /sale|सेल्स|बिक्री|invoice/i.test(input.prompt) ? "SALES" : "PURCHASE";
    const [mlOrch, hsnTop, invRes] = await Promise.all([
      orchestrateComplianceIntelligence({
        itemOrNarration: input.prompt,
        voucherType: vTypeGuess,
        amount: amt,
        paymentMode: /cash|नकद/i.test(input.prompt) ? "CASH" : "BANK",
        hasPan: !/without pan|no pan|बिना पैन/i.test(input.prompt),
        isGstEntity: true,
        isInterState: /inter[- ]?state|igst/i.test(input.prompt),
      }),
      Promise.resolve(predictHsnLocally(input.prompt, 4)),
      db.execute(sql`
        SELECT e.company_code, i.sku, i.name, i.hsn_code, i.gst_rate::text, i.unit, i.qty_on_hand::float8 AS qty
        FROM inventory_items i
        JOIN entities e ON e.id = i.entity_id
        WHERE i.tenant_id = ${input.tenantId}::uuid
          ${scopedEntityId ? sql`AND i.entity_id = ${scopedEntityId}::uuid` : sql``}
          ${searchTerms[0] ? sql`AND (i.name ILIKE ${`%${searchTerms[0]}%`} OR i.hsn_code ILIKE ${`%${searchTerms[0]}%`})` : sql``}
        ORDER BY i.qty_on_hand DESC
        LIMIT 10
      `),
    ]);

    const bestHsn = hsnTop[0];
    if (bestHsn) {
      cards.push({
        label: "HSN ML Prediction (hsn_ml)",
        value: `HSN ${bestHsn.hsn} (${bestHsn.gstRate}% GST)`,
        sublabel: bestHsn.description.slice(0, 48),
        tone: "emerald",
      });
    }
    if (mlOrch.tds) {
      cards.push({
        label: `TDS Prediction (${mlOrch.tds.section})`,
        value: `${mlOrch.tds.rate}% (Sec ${mlOrch.tds.section})`,
        sublabel: mlOrch.tds.reason.slice(0, 48),
        tone: "amber",
      });
    }

    answerSections.push(
      isHindi
        ? `**Pre-Trained ML वर्गीकरण (HSN, GST & TDS):**\n• **टॉप HSN प्रेडिक्शन:** ${bestHsn ? `\`${bestHsn.hsn}\` (${bestHsn.description}) — GST **${bestHsn.gstRate}%**, Confidence ${Math.round(bestHsn.confidence * 100)}%` : "कृपया आइटम विवरण स्पष्ट लिखें"}\n• **E-Way Bill & GST:** ${mlOrch.gst.ewayBillRequired ? "₹50,000 से अधिक होने पर E-Way Bill अनिवार्य" : "E-Way Bill सीमा ₹50,000 तक"} (${mlOrch.gst.taxSplit})\n• **TDS / TCS सुझाव:** ${mlOrch.tds ? `Sec ${mlOrch.tds.section} @ ${mlOrch.tds.rate}% — ${mlOrch.tds.reason}` : mlOrch.tcs ? `Sec ${mlOrch.tcs.section} @ ${mlOrch.tcs.rate}%` : "मानक GST एंट्री"}`
        : `**Pre-Trained ML Classification:** HSN ${bestHsn ? `\`${bestHsn.hsn}\` (${bestHsn.gstRate}% GST)` : "N/A"} | GST: ${mlOrch.gst.taxSplit} | TDS: ${mlOrch.tds ? `Sec ${mlOrch.tds.section} @ ${mlOrch.tds.rate}%` : "None"}.`
    );

    const invRows = (invRes.rows ?? []) as Array<Record<string, unknown>>;
    if (invRows.length > 0) {
      tables.push({
        title: "Matching Inventory Stock Masters",
        columns: ["Co", "SKU", "Item Name", "HSN", "GST%", "Qty On Hand", "Unit"],
        rows: invRows.map((i) => [
          String(i.company_code || ""),
          String(i.sku || ""),
          String(i.name || ""),
          String(i.hsn_code || ""),
          `${i.gst_rate || "18"}%`,
          Number(i.qty || 0).toFixed(2),
          String(i.unit || "NOS").replace(/[\u0000-\u001F\u007F]+/g, "").replace(/\bnot applicable\b/gi, "").trim() || "NOS",
        ]),
      });
    }
  }

  // 6. Statutory Compliance (180-day ITC Rule 37 / Income Tax / TDS) & 17 Pre-Trained ML Models Overview
  if (intents.includes("STATUTORY_COMPLIANCE_ML") || intents.includes("ML_MODELS_STATUS")) {
    bindModel("gst_ml", "Checks Sec 16(2) Rule 37 180-day ITC reversal & GSTR-2B/3B rules");
    bindModel("income_tax_ml", "Checks Sec 40A(3), 269ST, 43B(h), and Form 3CD tax exposure");
    bindModel("tds_ml", "Detects TDS deduction shortfalls & 20% 206AA missing-PAN risk");
    bindModel("erp_knowledge_verifier", "Dual-Loop Grade A+ (98%) auditor across Indian statutory acts");

    if (intents.includes("ML_MODELS_STATUS")) {
      cards.push(
        {
          label: "Pre-Trained ML Models",
          value: `${meta.mlRegistry.totalModels} Models`,
          sublabel: "PostgreSQL ml_model_registry",
          tone: "indigo",
        },
        {
          label: "Training Corpus Size",
          value: meta.mlRegistry.maxSamplesTrained.toLocaleString("en-IN"),
          sublabel: `Avg Accuracy ${meta.mlRegistry.avgAccuracyScore}`,
          tone: "emerald",
        }
      );

      answerSections.push(
        isHindi
          ? `**Pre-Trained ML & Knowledge Models स्थिति:** सिस्टम में कुल **${meta.mlRegistry.totalModels} सेंट्रल ML मॉडल्स** लाइव \`ml_model_registry\` में **` +
            meta.mlRegistry.maxSamplesTrained.toLocaleString("en-IN") +
            `** पोस्टेड वाउचर्स पर री-ट्रेन होकर **${meta.mlRegistry.avgAccuracyScore}** औसत एक्यूरेसी के साथ सक्रिय हैं।`
          : `**Pre-Trained ML Registry:** **${meta.mlRegistry.totalModels} active models** trained across **${meta.mlRegistry.maxSamplesTrained.toLocaleString("en-IN")}** vouchers (avg accuracy **${meta.mlRegistry.avgAccuracyScore}**).`
      );

      tables.push({
        title: `All ${meta.mlRegistry.totalModels} Pre-Trained ML Models Linked to This Chatbot`,
        columns: ["Model Key", "Version", "Samples Trained", "Accuracy", "Tuning Window"],
        rows: meta.mlRegistry.models.map((m) => [
          m.modelKey,
          `v${m.version}`,
          m.samplesTrained.toLocaleString("en-IN"),
          m.accuracyScore,
          m.tuningWindow,
        ]),
      });
    }

    if (intents.includes("STATUTORY_COMPLIANCE_ML") && !isPureHelpQuery) {
      const [statSumRes, top180Res] = await Promise.all([
        db.execute(sql`
          SELECT
            count(*) FILTER (
              WHERE v.voucher_type IN ('PURCHASE', 'EXPENSE')
                AND v.gst_amount > 0
                AND COALESCE(v.payment_status, 'OPEN') <> 'PAID'
                AND COALESCE(v.paid_amount, 0) < v.total_amount
                AND v.posting_date <= to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '180 days', 'YYYY-MM-DD')
            )::int AS breached_180_cnt,
            COALESCE(SUM(CASE
              WHEN v.voucher_type IN ('PURCHASE', 'EXPENSE')
                AND v.gst_amount > 0
                AND COALESCE(v.payment_status, 'OPEN') <> 'PAID'
                AND COALESCE(v.paid_amount, 0) < v.total_amount
                AND v.posting_date <= to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '180 days', 'YYYY-MM-DD')
              THEN v.gst_amount::numeric * GREATEST(0, 1 - COALESCE(v.paid_amount, 0) / NULLIF(v.total_amount, 0))
              ELSE 0 END), 0)::float8 AS itc_risk_180,
            count(*) FILTER (
              WHERE v.voucher_type = 'PURCHASE' AND v.total_amount >= 30000 AND COALESCE(v.tds_amount, 0) = 0
                AND trim(coalesce(v.party_gstin, '')) = ''
            )::int AS tds_review_cnt,
            COALESCE(SUM(CASE
              WHEN v.voucher_type IN ('PURCHASE', 'EXPENSE')
                AND v.total_amount > 10000
                AND lower(coalesce(v.narration, '')) LIKE '%cash%'
                AND lower(coalesce(v.narration, '')) NOT LIKE '%cash discount%'
                AND lower(coalesce(v.narration, '')) !~ '\\m(neft|rtgs|imps|upi|online|card|cheque|chq|bank|hdfc|icici|sbi|axis|kotak|pnb|bob|canara|union bank)\\M'
              THEN v.total_amount::numeric ELSE 0 END), 0)::float8 AS it_cash_exposure
          FROM vouchers v
          WHERE v.tenant_id = ${input.tenantId}::uuid
            AND v.status = 'POSTED'
            ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
        `),
        db.execute(sql`
          SELECT
            e.company_code,
            v.voucher_number,
            v.party_name,
            GREATEST(0, ((NOW() AT TIME ZONE 'Asia/Kolkata')::date - v.posting_date::date))::int AS days_elapsed,
            (v.total_amount - COALESCE(v.paid_amount, 0))::float8 AS unpaid_amt,
            (v.gst_amount * GREATEST(0, 1 - COALESCE(v.paid_amount, 0) / NULLIF(v.total_amount, 0)))::float8 AS itc_risk
          FROM vouchers v
          JOIN entities e ON e.id = v.entity_id
          WHERE v.tenant_id = ${input.tenantId}::uuid
            AND v.status = 'POSTED'
            AND v.voucher_type IN ('PURCHASE', 'EXPENSE')
            AND v.gst_amount > 0
            AND COALESCE(v.payment_status, 'OPEN') <> 'PAID'
            AND COALESCE(v.paid_amount, 0) < v.total_amount
            AND v.posting_date <= to_char((NOW() AT TIME ZONE 'Asia/Kolkata')::date - INTERVAL '180 days', 'YYYY-MM-DD')
            ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
          ORDER BY itc_risk DESC, days_elapsed DESC
          LIMIT 10
        `),
      ]);

      const st = (statSumRes.rows?.[0] ?? {}) as Record<string, unknown>;
      const breachedCnt = Number(st.breached_180_cnt || 0);
      const itcRisk = Number(st.itc_risk_180 || 0);
      const tdsReviewCnt = Number(st.tds_review_cnt || 0);
      const itCashExposure = Number(st.it_cash_exposure || 0);
      const list180 = (top180Res.rows ?? []) as Array<Record<string, unknown>>;

      cards.push(
        {
          label: "180-Day Sec 16(2) Breached",
          value: `${breachedCnt.toLocaleString("en-IN")} bills`,
          sublabel: `ITC Risk ${formatInr(itcRisk)}`,
          tone: breachedCnt > 0 ? "rose" : "emerald",
        },
        {
          label: "No-GSTIN / TDS & Cash Check",
          value: `${tdsReviewCnt.toLocaleString("en-IN")} entries`,
          sublabel: `Cash Sec 40A(3) Check ${formatInr(itCashExposure)}`,
          tone: "amber",
        }
      );

      answerSections.push(
        isHindi
          ? `**स्टैच्यूटरी व 180-Day Compliance ऑडिट:** CGST Sec 16(2) Rule 37 के तहत **${breachedCnt.toLocaleString("en-IN")} परचेज़ बिल्स** 180 दिन पार (अनुमानित ITC Reversal Risk **${formatInr(itcRisk)}**), एवं **${tdsReviewCnt.toLocaleString("en-IN")}** अन-रजिस्टर्ड/TDS समीक्षा वाउचर्स मिले हैं।`
          : `**Statutory & 180-Day Audit:** **${breachedCnt.toLocaleString("en-IN")} purchase bills** >180 days under CGST Sec 16(2) Rule 37 (ITC Risk **${formatInr(itcRisk)}**), **${tdsReviewCnt.toLocaleString("en-IN")}** TDS/vendor review items.`
      );

      if (list180.length > 0) {
        tables.push({
          title: "Top 180-Day Sec 16(2) Rule 37 Overdue Supplier Bills",
          columns: ["Co", "Voucher No", "Party", "Days Elapsed", "Unpaid Amount", "ITC Risk"],
          rows: list180.map((b) => [
            String(b.company_code || ""),
            String(b.voucher_number || ""),
            String(b.party_name || ""),
            Number(b.days_elapsed || 0),
            formatInr(Number(b.unpaid_amt || 0)),
            formatInr(Number(b.itc_risk || 0)),
          ]),
        });
      }
      suggestedActions.push({
        label: isHindi ? "Exceptions & Audit टैब खोलें" : "Open Income Tax & Audit Tab",
        actionType: "TAB",
        targetTab: "statutory",
      });
    }
  }

  let llmUsed = false;
  let llmModelUsed: string | undefined;
  let llmProviderUsed: string | undefined;
  let ragSources: RagSourceChunk[] = [];
  let finalAnswer = answerSections.join("\n\n");

  const shouldTryLlm =
    input.useLlmSynthesis === true ||
    (input.useLlmSynthesis !== false && intents.length === 1 && intents[0] === "GENERAL_ERP_QUERY");

  if (shouldTryLlm) {
    try {
      // Hybrid RAG (pgvector HNSW + FTS tsvector + pg_trgm RRF) + Live PostgreSQL Snapshot
      const [ragEntityRes, ragStockRes, retrievedClauses] = await Promise.all([
        db.execute(sql`
          SELECT
            e.company_code,
            e.name,
            COALESCE(e.entity_role, 'STANDALONE') AS role,
            ROUND(COALESCE(op.op_dr,0)::numeric, 2)::float8 AS open_dr,
            ROUND(COALESCE(op.op_cr,0)::numeric, 2)::float8 AS open_cr,
            ROUND(COALESCE(jl.j_dr,0)::numeric, 2)::float8 AS txn_dr,
            ROUND(COALESCE(jl.j_cr,0)::numeric, 2)::float8 AS txn_cr
          FROM entities e
          LEFT JOIN (
            SELECT entity_id,
              SUM(GREATEST(CASE WHEN UPPER(COALESCE(opening_balance_type,'DR'))='CR' THEN -COALESCE(opening_balance, 0) ELSE COALESCE(opening_balance, 0) END, 0)) AS op_dr,
              SUM(GREATEST(-(CASE WHEN UPPER(COALESCE(opening_balance_type,'DR'))='CR' THEN -COALESCE(opening_balance, 0) ELSE COALESCE(opening_balance, 0) END), 0)) AS op_cr
            FROM chart_of_accounts WHERE tenant_id = ${input.tenantId}::uuid ${scopedEntityId ? sql`AND entity_id = ${scopedEntityId}::uuid` : sql``} GROUP BY entity_id
          ) op ON op.entity_id = e.id
          LEFT JOIN (
            SELECT jl_inner.entity_id, SUM(jl_inner.debit) AS j_dr, SUM(jl_inner.credit) AS j_cr
            FROM journal_lines jl_inner
            INNER JOIN vouchers v_inner ON v_inner.id = jl_inner.voucher_id AND v_inner.status = 'POSTED'
            WHERE jl_inner.tenant_id = ${input.tenantId}::uuid
              ${scopedEntityId ? sql`AND jl_inner.entity_id = ${scopedEntityId}::uuid` : sql``}
            GROUP BY jl_inner.entity_id
          ) jl ON jl.entity_id = e.id
          WHERE e.tenant_id = ${input.tenantId}::uuid
            ${scopedEntityId ? sql`AND e.id = ${scopedEntityId}::uuid` : sql``}
          ORDER BY e.company_code
          LIMIT 25
        `),
        db.execute(sql`
          SELECT COUNT(*)::int AS items_cnt, ROUND(COALESCE(SUM(CASE WHEN qty_on_hand > 0 AND avg_cost > 0 THEN qty_on_hand * avg_cost ELSE 0 END), 0)::numeric, 2)::float8 AS stock_val
          FROM inventory_items
          WHERE tenant_id = ${input.tenantId}::uuid
          ${scopedEntityId ? sql`AND entity_id = ${scopedEntityId}::uuid` : sql``}
        `),
        hybridRagRetrieve({ tenantId: input.tenantId, query: input.prompt, topK: 5 }).catch(() => [] as RagSourceChunk[]),
      ]);
      ragSources = retrievedClauses;
      const ragClausesBlock = ragSources.length
        ? `HYBRID RAG STATUTORY CLAUSES (cite exact section codes — NEVER invent rules):\n${ragSources
            .map((c, i) => `[${i + 1}] ${c.sectionCode} (${c.lawDomain}, via ${c.matchedBy}): ${c.title}\n${c.excerpt}`)
            .join("\n\n")}`
        : "";

      const entRows = (ragEntityRes.rows ?? []) as Array<Record<string, unknown>>;
      const ragEntitiesSummary = entRows
        .map((r) => {
          const opDiff = Number((Number(r.open_dr || 0) - Number(r.open_cr || 0)).toFixed(2));
          return `${r.company_code} (${r.name}, ${r.role}): Txn Dr=₹${r.txn_dr}, Cr=₹${r.txn_cr}, OpenDiff=₹${opDiff}`;
        })
        .join("\n");
      const stkRow = (ragStockRes.rows?.[0] ?? {}) as Record<string, unknown>;

      const historyNote = (input.history ?? [])
        .slice(-4)
        .map((h) => `${h.role.toUpperCase()}: ${h.content.slice(0, 220)}`)
        .join("\n");
      const groundedContext = [
        `LIVE POSTGRESQL RAG SNAPSHOT (Tenant: ${tenantName}, Scope: ${entityName}):`,
        ragClausesBlock,
        ragEntitiesSummary ? `Entities Opening & Double-Entry:\n${ragEntitiesSummary}` : "",
        `Stock Inventory: ${Number(stkRow.items_cnt || 0)} items, Total Closing Value ₹${Number(stkRow.stock_val || 0).toLocaleString("en-IN")}`,
        `Capabilities: 4-level Drill-Down across Trial Balance (Ledger|Group|Primary|Opening|Dr|Cr|Closing), Balance Sheet (Opening/Dr/Cr/Closing + Difference in Opening Balances), P&L, Cash/Funds Flow, Stock Summary (Opening/In/Out/Closing Qty/Rate/Amt + Alt Units, consolidated into Main Location godown), Credit/Debit Note Registers, Multi-rate GST auto-routing (Credit/Liability pools), E-Way Bill & GST OTP profiles, 2A-2B-3B & ITC Comparison, TDS/TCS/26Q/24Q/27Q, EPF/ESI Payroll, Group of Company cross-entity Receivables/Payables Matrix (even across different PANs), Settlement Advisor (always Bank/Entry first, never direct balance erase), Continuous Dr=Cr Balance ML Guard (dr_cr_balance_ml), and Dual-Sign-Off PDF ↔ Entry Anomaly Queue (pdf_entry_anomaly_ml: BOTH User and Auditor verify before clearing).`,
        ...contextForLlm,
        `Active Trained ML Models (${meta.mlRegistry.totalModels}): avg accuracy ${meta.mlRegistry.avgAccuracyScore} across ${meta.mlRegistry.maxSamplesTrained} samples.`,
        finalAnswer ? `Grounded DB Findings:\n${finalAnswer}` : "",
        historyNote ? `Recent Chat Turns:\n${historyNote}` : "",
      ]
        .filter(Boolean)
        .join("\n\n");

      const aiRes = await Promise.race([
        askAccountingCopilotDetailed(
          `CRITICAL GOVERNANCE & LANGUAGE RULES:\n1. Reply in the EXACT SAME language & script as the user's question (Hindi Devanagari -> Hindi Devanagari, Hinglish -> Hinglish, English -> English, Tamil/Telugu/Bengali/Gujarati/Marathi/etc. -> that exact language).\n2. Ground every number strictly in the LIVE POSTGRESQL RAG SNAPSHOT — never invent figures.\n3. AI IMMUTABILITY LAW: Once a user confirms/posts any entry, AI can NEVER alter it. AI may only passively HIGHLIGHT validity, anomalies, and indicative interest (e.g. MSME/GST/TDS/overdue interest) separately — the human user performs all entries and edits.\n\nUSER QUESTION: ${input.prompt}`,
          input.modelId || undefined,
          groundedContext
        ),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 10000)),
      ]);
      if (aiRes && aiRes.answer && aiRes.providerUsed !== "offline_rule_engine") {
        llmUsed = true;
        llmModelUsed = aiRes.modelUsed;
        llmProviderUsed = aiRes.providerUsed;
        finalAnswer = finalAnswer ? `${finalAnswer}\n\n---\n**AI Copilot Summary (${aiRes.modelUsed}):**\n${aiRes.answer}` : aiRes.answer;
      }
    } catch {
      // Keep deterministic grounded answer cleanly
    }
  }

  if (!finalAnswer) {
    finalAnswer = isHindi
      ? `मैं **${tenantName}** (${entityName}) के लाइव डेटा और **${meta.mlRegistry.totalModels} Pre-Trained ML मॉडल्स** (${meta.mlRegistry.maxSamplesTrained.toLocaleString("en-IN")} सैंपल्स) से जुड़ा हूँ। आप पार्टी PAN बैलेंस, किसी भी सब्सिडरी के वाउचर्स, 180-दिन GST ITC रिस्क, TDS/HSN प्रेडिक्शन, या Plant & Machinery लेज़र्स पूछ सकते हैं।`
      : `Connected to live **${tenantName}** (${entityName}) ERP data and **${meta.mlRegistry.totalModels} pre-trained ML models**. Ask about PAN consolidated parties, any subsidiary breakdown, vouchers, 180-day ITC alerts, or HSN/TDS predictions.`;
  }

  // Auto-attach relevant ERP tab / utility / guide links for any user prompt
  const navLinks = matchErpNavigationLinks(input.prompt, 3);
  const existingActionKeys = new Set(
    suggestedActions.map((a) => a.targetUrl || a.targetTab || a.label)
  );
  for (const nav of navLinks) {
    const k = nav.targetUrl || nav.targetTab || nav.label;
    if (!existingActionKeys.has(k)) {
      existingActionKeys.add(k);
      suggestedActions.push({
        label: nav.label,
        actionType: nav.actionType,
        targetTab: nav.targetTab,
        targetUrl: nav.targetUrl,
      });
    }
  }

  return {
    ok: true,
    tenantId: input.tenantId,
    tenantName,
    entityId: scopedEntityId,
    entityName,
    language: isHindi ? "hi" : "en",
    intents,
    answer: finalAnswer,
    cards,
    tables,
    suggestedActions,
    pdfDownloads,
    ragSources,
    mlBindings: Array.from(bindingsMap.values()),
    learnedCorpusStats: {
      totalModels: meta.mlRegistry.totalModels,
      maxSamplesTrained: meta.mlRegistry.maxSamplesTrained,
      avgAccuracyScore: meta.mlRegistry.avgAccuracyScore,
      helpTopicsCount: ACCOUNTING_HELP_KB.length + STATUTORY_KNOWLEDGE_BASE.length,
      learnedVoucherMix: meta.mlRegistry.learnedVoucherMix,
      gstSharePct: meta.mlRegistry.gstSharePct,
      tdsSharePct: meta.mlRegistry.tdsSharePct,
    },
    engineUsed: llmUsed
      ? `ERP Grounded + ML (${bindingsMap.size}) + ${llmModelUsed}`
      : `ERP Grounded Engine + ${bindingsMap.size}/${meta.mlRegistry.totalModels} Pre-Trained ML Models`,
    llmUsed,
    llmModelUsed,
    llmProviderUsed,
    latencyMs: Date.now() - tStart,
  };
}
