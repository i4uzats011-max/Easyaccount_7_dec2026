import type { Entity, GlAccount, PartyProfile, Voucher } from "@/db/schema";
import { scoreBankEntryWithMlState, type BankModelEntityState } from "@/lib/bank-ml-scoring";
import type { BankPaymentMode } from "@/lib/bank-statement-parser";
import { matchEntityByDocument } from "@/lib/entity-matcher";
import { scoreFuzzyMatch } from "@/lib/fuzzy-match";
import type { HistoricalJournalLineLite } from "@/lib/predictive-ledger";

export type BankEntryType = "PAYMENT" | "RECEIPT";

export type LedgerPredictionSource =
  | "ML_MODEL"
  | "BANK_HISTORY"
  | "VOUCHER_HISTORY"
  | "PARTY_MASTER"
  | "FUZZY_GL"
  | "CONTRA_RULE"
  | "DOMAIN_RULE"
  | "NEW_LEDGER";

export interface CandidateLedgerSuggestion {
  accountId: string;
  accountName: string;
  glCode: string;
  accountGroup: string;
  subGroup: string;
  confidence: number;
  reason: string;
  source: LedgerPredictionSource;
}

export interface BankRawTxnInput {
  id?: string;
  suspenseId?: string;
  date: string;
  partyName: string;
  amount: number;
  type: BankEntryType;
  narration: string;
  refNo?: string;
  paymentMode?: BankPaymentMode;
}

export interface BankPredictedRow extends BankRawTxnInput {
  rowKey: string;
  predictedLedgerId: string;
  predictedLedgerName: string;
  predictedGlCode: string;
  predictedAccountGroup: string;
  predictedSubGroup: string;
  confidence: number;
  reason: string;
  source: LedgerPredictionSource;
  suggestCreateNew: boolean;
  suggestedNewGroup: "ASSET" | "LIABILITY" | "REVENUE" | "EXPENSE";
  suggestedNewSubGroup: string;
  topCandidates: CandidateLedgerSuggestion[];
  possibleDuplicate: {
    voucherId: string;
    voucherNumber: string;
    postingDate: string;
    voucherType: string;
    partyName: string;
    amount: number;
  } | null;
  confirmed: false; // Strictly NEVER auto-confirmed — user must confirm 100% of entries
}

export interface BankEntityMatchInfo {
  entityId: string;
  entityName: string;
  companyCode: string;
  reason: "BANK_ACCOUNT_EXACT" | "GSTIN_EXACT" | "PAN_EXACT" | "NAME_EXACT" | "NAME_PARTIAL" | "NAME_TOKENS" | "SINGLE_COMPANY";
  label: string;
}

const BANK_DOMAIN_RULES: Array<{
  keywords: RegExp;
  accountMatchers: RegExp;
  groups: Array<GlAccount["account_group"]>;
  label: string;
  side?: BankEntryType;
  defaultSubGroup: string;
}> = [
  {
    keywords: /\b(bank\s*chgs?|bank\s*charges?|sms\s*(?:alert\s*)?(?:chgs?|charges?)|folio\s*chgs?|amc\s*chgs?|annual\s*fees?|debit\s*card\s*fees?|cheque\s*bounce|return\s*chgs?|neft\s*chgs?|rtgs\s*chgs?|imps\s*chgs?|commission\s*chgs?|service\s*chgs?|forex\s*chgs?|swift\s*chgs?|processing\s*fees?|maint(?:enance)?\s*charges?|gst\s*on\s*bank)\b/i,
    accountMatchers: /bank charge|bank fee|finance cost|operating|admin|indirect expense/i,
    groups: ["EXPENSE"],
    side: "PAYMENT",
    label: "Bank Charges Rule",
    defaultSubGroup: "Indirect Expenses",
  },
  {
    keywords: /\b(int(?:erest)?\s*(?:pd|paid|credit|rec|received|on\s*fd|on\s*sb|on\s*dep)|savings\s*int|fd\s*int)\b/i,
    accountMatchers: /interest income|interest received|other income|finance|interest/i,
    groups: ["REVENUE", "EXPENSE"],
    side: "RECEIPT",
    label: "Bank Interest Rule",
    defaultSubGroup: "Indirect Incomes",
  },
  {
    keywords: /\b(loan\s*emi|emi\b|od\s*int|cc\s*int|term\s*loan|interest\s*debited|int\.?\s*coll)\b/i,
    accountMatchers: /interest|finance cost|loan|emi/i,
    groups: ["EXPENSE", "LIABILITY"],
    side: "PAYMENT",
    label: "Loan EMI / Interest Rule",
    defaultSubGroup: "Indirect Expenses",
  },
  {
    keywords: /\b(gst\s*challan|cbic|gst\s*pmt|pmt-06|pmt06|electronic\s*cash|cpin|igst\s*pay|cgst\s*pay|sgst\s*pay)\b/i,
    accountMatchers: /gst|cash ledger|duties|electronic cash|tax/i,
    groups: ["ASSET", "LIABILITY"],
    side: "PAYMENT",
    label: "GST Challan / PMT-06 Rule",
    defaultSubGroup: "Duties & Taxes",
  },
  {
    keywords: /\b(tds\s*challan|challan\s*281|oltas|tin[-\s]?nsdl|income\s*tax|advance\s*tax|self\s*assessment|provisions?\s*tax)\b/i,
    accountMatchers: /tds|income tax|advance tax|duties|tax payable/i,
    groups: ["LIABILITY", "ASSET"],
    side: "PAYMENT",
    label: "TDS / Income Tax Challan Rule",
    defaultSubGroup: "Duties & Taxes",
  },
  {
    keywords: /\b(customs?|icegate|gib\/.*icegate|boe\s*duty|import\s*duty|bill\s*of\s*entry|beincml)\b/i,
    accountMatchers: /duty\s*payable|customs?|duty|import|duties/i,
    groups: ["EXPENSE", "ASSET", "LIABILITY"],
    side: "PAYMENT",
    label: "Customs / ICEGATE Duty Rule",
    defaultSubGroup: "Duties & Taxes",
  },
  {
    keywords: /\b(salary|salaries|wages|payroll|stipend|bonus|staff\s*sal)\b/i,
    accountMatchers: /salary|wages|payroll|employee|staff/i,
    groups: ["EXPENSE", "LIABILITY"],
    side: "PAYMENT",
    label: "Payroll / Salary Rule",
    defaultSubGroup: "Indirect Expenses",
  },
  {
    keywords: /\b(epf|epfo|pf\s*challan|esi\b|esic|provident\s*fund)\b/i,
    accountMatchers: /epf|esi|pf\b|payroll|statutory/i,
    groups: ["LIABILITY", "EXPENSE"],
    side: "PAYMENT",
    label: "EPF / ESIC Statutory Rule",
    defaultSubGroup: "Current Liabilities",
  },
  {
    keywords: /\b(rent|lease|warehouse\s*rent|godown\s*rent|office\s*rent)\b/i,
    accountMatchers: /rent|lease/i,
    groups: ["EXPENSE"],
    side: "PAYMENT",
    label: "Rent / Lease Expense Rule",
    defaultSubGroup: "Indirect Expenses",
  },
  {
    keywords: /\b(electricity|bescom|msedcl|tata\s*power|bses|adani\s*elec|power\s*bill|eb\s*bill|water\s*bill|gas\s*bill|utility)\b/i,
    accountMatchers: /electric|power|utility|operating|admin/i,
    groups: ["EXPENSE"],
    side: "PAYMENT",
    label: "Electricity & Utilities Rule",
    defaultSubGroup: "Indirect Expenses",
  },
  {
    keywords: /\b(airtel|jio|vi\b|vodafone|bsnl|act\s*fiber|broadband|internet|telecom|telephone|mobile\s*bill)\b/i,
    accountMatchers: /telephone|internet|telecom|communication|conveyance|operating|admin/i,
    groups: ["EXPENSE"],
    side: "PAYMENT",
    label: "Telecom & Internet Rule",
    defaultSubGroup: "Indirect Expenses",
  },
  {
    keywords: /\b(freight|transport|logistics|lorry|cha\b|clearing|cfs\b|shipping|courier|delhivery|bluedart|dtdc|fedex|dhl|maersk|msc)\b/i,
    accountMatchers: /freight|transport|clearing|cha|shipping|courier|logistics|direct expense/i,
    groups: ["EXPENSE", "LIABILITY"],
    side: "PAYMENT",
    label: "Freight / CHA / Logistics Rule",
    defaultSubGroup: "Direct Expenses",
  },
  {
    keywords: /\b(petrol|diesel|fuel|hpcl|bpcl|iocl|indian\s*oil|shell|fastag|toll|uber|ola|rapido|conveyance|travel|irctc|indigo|air\s*india)\b/i,
    accountMatchers: /fuel|petrol|travel|conveyance|vehicle|operating|admin/i,
    groups: ["EXPENSE"],
    side: "PAYMENT",
    label: "Fuel / Travel / Conveyance Rule",
    defaultSubGroup: "Indirect Expenses",
  },
  {
    keywords: /\b(audits?|auditing|legal|advocates?|lawyers?|consult\w*|ca\s*fees?|professional\w*|retainers?|accounting\s*fees?)\b/i,
    accountMatchers: /professional|legal|audit|consult|fees/i,
    groups: ["EXPENSE"],
    side: "PAYMENT",
    label: "Professional / Audit Fee Rule",
    defaultSubGroup: "Indirect Expenses",
  },
  {
    keywords: /\b(insurance|lic\b|bajaj\s*allianz|icici\s*lombard|hdfc\s*ergo|new\s*india\s*assur|star\s*health)\b/i,
    accountMatchers: /insurance|operating|admin/i,
    groups: ["EXPENSE"],
    side: "PAYMENT",
    label: "Insurance Premium Rule",
    defaultSubGroup: "Indirect Expenses",
  },
  {
    keywords: /\b(repair|maintenance|amc\b|service\s*center|servicing)\b/i,
    accountMatchers: /repair|maintenance|amc|operating/i,
    groups: ["EXPENSE"],
    side: "PAYMENT",
    label: "Repairs & Maintenance Rule",
    defaultSubGroup: "Indirect Expenses",
  },
  {
    keywords: /\b(aws|amazon\s*web|google\s*cloud|azure|microsoft|zoho|tally|adobe|openai|hosting|domain|saas|software)\b/i,
    accountMatchers: /software|subscription|it\b|cloud|office|operating|admin/i,
    groups: ["EXPENSE"],
    side: "PAYMENT",
    label: "Software / Cloud Subscription Rule",
    defaultSubGroup: "Indirect Expenses",
  },
  {
    keywords: /\b(commission|brokerage)\b/i,
    accountMatchers: /commission|brokerage/i,
    groups: ["EXPENSE", "REVENUE"],
    label: "Commission / Brokerage Rule",
    defaultSubGroup: "Indirect Expenses",
  },
];

function isBankLedger(acc: GlAccount): boolean {
  return (
    acc.is_bank_account ||
    acc.gl_code === "100200" ||
    /bank accounts?/i.test(acc.sub_group || "") ||
    /\b(hdfc|icici|sbi|axis|kotak|pnb|canara|bob|baroda|union bank|indusind|yes bank|idfc|federal bank|idbi|bank current|current a\/c|savings a\/c)\b/i.test(
      acc.name
    )
  );
}

function isCashLedger(acc: GlAccount): boolean {
  return (
    acc.gl_code === "100100" ||
    /cash-in-hand|cash in hand/i.test(`${acc.sub_group || ""} ${acc.name}`)
  );
}

function isControlTaxLedger(acc: GlAccount): boolean {
  return /\b(round off|suspense|cgst|sgst|igst|output|input)\b/i.test(acc.name);
}

function norm(s: string | null | undefined): string {
  return (s || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(s: string): string[] {
  const stop = new Set([
    "pvt", "ltd", "llp", "inc", "corp", "private", "limited", "company",
    "overseas", "international", "enterprises", "enterprise", "traders",
    "trading", "solutions", "logistics", "logist", "agencies", "global",
    "impex", "exports", "export", "imports", "import", "industries",
    "associates", "services", "corporation", "group", "stores", "store",
    "developers", "components", "accessories", "lines", "line", "house",
    "neft", "rtgs", "imps", "upi", "inf", "inft", "mmt", "gib", "bil", "onl",
    "transfer", "ref", "utr", "cr", "dr", "to", "by", "the", "and", "for",
    "from", "bank", "india", "payment", "receipt", "bill", "accneftrecsend",
  ]);
  return norm(s)
    .split(" ")
    .filter((t) => t.length >= 3 && !stop.has(t));
}

export function matchBankStatementToEntity(params: {
  entities: Entity[];
  accounts: GlAccount[];
  detectedCompanyName?: string;
  detectedGstin?: string;
  detectedPan?: string;
  detectedAccountNo?: string;
  detectedIfsc?: string;
  detectedBankName?: string;
}): {
  matchedEntity: BankEntityMatchInfo | null;
  matchedBankAccountId: string | null;
} {
  const {
    entities,
    accounts,
    detectedCompanyName = "",
    detectedGstin = "",
    detectedPan = "",
    detectedAccountNo = "",
    detectedIfsc = "",
    detectedBankName = "",
  } = params;

  if (entities.length === 0) return { matchedEntity: null, matchedBankAccountId: null };

  const cleanAccDigits = detectedAccountNo.replace(/\D/g, "");
  const cleanIfsc = detectedIfsc.trim().toUpperCase();
  const cleanPan = detectedPan.trim().toUpperCase();

  let matchedEntity: BankEntityMatchInfo | null = null;
  let matchedBankAccountId: string | null = null;

  // 1. Exact Bank Account No match against chartOfAccounts (most reliable!)
  if (cleanAccDigits.length >= 6) {
    const tail = cleanAccDigits.slice(-6);
    const accHit = accounts.find((a) => {
      if (!a.entity_id || !isBankLedger(a)) return false;
      const explicitDigits = (a.bank_account_no || "").replace(/\D/g, "");
      if (explicitDigits.length >= 4) {
        return (
          explicitDigits === cleanAccDigits ||
          explicitDigits.endsWith(tail) ||
          (explicitDigits.length >= 6 && cleanAccDigits.endsWith(explicitDigits.slice(-6)))
        );
      }
      const nameDigits = (a.name || "").replace(/\D/g, "");
      return nameDigits.length >= 6 && (nameDigits === cleanAccDigits || nameDigits.endsWith(tail) || cleanAccDigits.endsWith(nameDigits.slice(-6)));
    });
    if (accHit && accHit.entity_id) {
      const ent = entities.find((e) => e.id === accHit.entity_id);
      if (ent) {
        matchedEntity = {
          entityId: ent.id,
          entityName: ent.name,
          companyCode: ent.company_code,
          reason: "BANK_ACCOUNT_EXACT",
          label: `Matched Bank A/c *${tail} (${accHit.name})`,
        };
        matchedBankAccountId = accHit.id;
      }
    }
  }

  // 2. GSTIN / Company Name match using existing entity-matcher
  if (!matchedEntity && (detectedGstin || detectedCompanyName)) {
    const m = matchEntityByDocument({
      entities,
      gstin: detectedGstin,
      name: detectedCompanyName,
    });
    if (m) {
      matchedEntity = {
        entityId: m.entity.id,
        entityName: m.entity.name,
        companyCode: m.entity.company_code,
        reason: m.reason,
        label: m.label,
      };
    }
  }

  // 3. PAN match
  if (!matchedEntity && cleanPan.length === 10) {
    const panHits = entities.filter(
      (e) =>
        (e.pan_number || "").toUpperCase() === cleanPan ||
        ((e.gstin || "").length === 15 && (e.gstin || "").slice(2, 12).toUpperCase() === cleanPan)
    );
    if (panHits.length === 1) {
      matchedEntity = {
        entityId: panHits[0].id,
        entityName: panHits[0].name,
        companyCode: panHits[0].company_code,
        reason: "PAN_EXACT",
        label: `Matched PAN ${cleanPan}`,
      };
    }
  }

  // 4. Single company default (still requires user confirmation!)
  if (!matchedEntity && entities.length === 1) {
    matchedEntity = {
      entityId: entities[0].id,
      entityName: entities[0].name,
      companyCode: entities[0].company_code,
      reason: "SINGLE_COMPANY",
      label: `Only company in workspace — please confirm`,
    };
  }

  // Find best Bank GL ledger within matched entity
  const targetEntityId = matchedEntity?.entityId ?? entities[0].id;
  if (!matchedBankAccountId) {
    const entBanks = accounts.filter((a) => a.entity_id === targetEntityId && isBankLedger(a));
    if (cleanAccDigits.length >= 4) {
      const tail4 = cleanAccDigits.slice(-4);
      const hit = entBanks.find((b) =>
        `${b.bank_account_no || ""} ${b.name}`.replace(/\D/g, "").includes(tail4)
      );
      if (hit) matchedBankAccountId = hit.id;
    }
    if (!matchedBankAccountId && cleanIfsc) {
      const hit = entBanks.find(
        (b) => (b.bank_ifsc || "").toUpperCase() === cleanIfsc || b.name.toUpperCase().includes(cleanIfsc)
      );
      if (hit) matchedBankAccountId = hit.id;
    }
    if (!matchedBankAccountId && detectedBankName && detectedBankName !== "Universal Indian Bank") {
      const bankTok = detectedBankName.split(/[\s(]/)[0].toLowerCase();
      if (bankTok.length >= 3) {
        const hit = entBanks.find((b) => `${b.bank_name || ""} ${b.name}`.toLowerCase().includes(bankTok));
        if (hit) matchedBankAccountId = hit.id;
      }
    }
    if (!matchedBankAccountId && entBanks.length > 0) {
      matchedBankAccountId = entBanks[0].id;
    }
  }

  return { matchedEntity, matchedBankAccountId };
}

/**
 * Predicts the best ledger name (and top alternatives) for every bank row, scoped strictly to one company (`entityId`).
 * NEVER sets `confirmed: true` — every single entry MUST be explicitly confirmed by the user.
 */
export function predictBankEntriesForEntity(params: {
  transactions: BankRawTxnInput[];
  accounts: GlAccount[];
  partyProfiles: PartyProfile[];
  historicalVouchers: Voucher[];
  historicalJournalLines: HistoricalJournalLineLite[];
  selectedBankAccountId?: string | null;
  learnedModelState?: BankModelEntityState | null;
}): BankPredictedRow[] {
  const {
    transactions,
    accounts,
    partyProfiles,
    historicalVouchers,
    historicalJournalLines,
    selectedBankAccountId,
    learnedModelState = null,
  } = params;

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const nonBankAccounts = accounts.filter((a) => a.id !== selectedBankAccountId);
  const cashAccount = nonBankAccounts.find(isCashLedger) ?? null;

  // Group journal lines by voucher for fast history lookup
  const linesByVoucher = new Map<string, HistoricalJournalLineLite[]>();
  for (const jl of historicalJournalLines) {
    if (!jl.account_id) continue;
    const list = linesByVoucher.get(jl.voucher_id);
    if (list) list.push(jl);
    else linesByVoucher.set(jl.voucher_id, [jl]);
  }

  // Filter strictly POSTED vouchers for history + duplicate checks (ignore DRAFT/CANCELLED/REJECTED)
  const postedVouchers = historicalVouchers.filter((v) => !v.status || v.status === "POSTED");

  // Map bank payment/receipt/journal history by normalized party & narration tokens
  const bankHistoryVouchers = postedVouchers.filter((v) =>
    ["PAYMENT", "RECEIPT", "BANK", "CONTRA", "JOURNAL"].includes(v.voucher_type)
  );

  // Build quick lookup from party name -> matching accountId
  const partyToGl = new Map<string, GlAccount>();
  for (const acc of nonBankAccounts) {
    const k = norm(acc.name);
    if (k) partyToGl.set(k, acc);
    const origK = norm(acc.tally_original_name);
    if (origK) partyToGl.set(origK, acc);
  }

  return transactions.map((txn, idx) => {
    const queryText = `${txn.partyName || ""} ${txn.narration || ""}`.trim();
    const qTokens = new Set(tokens(queryText));
    const qPartyNorm = norm(txn.partyName);
    const rowKey = txn.id || txn.suspenseId || `row-${idx + 1}-${Date.now().toString(36)}`;

    const candidatesMap = new Map<string, CandidateLedgerSuggestion>();
    const addCandidate = (
      acc: GlAccount,
      confidence: number,
      reason: string,
      source: LedgerPredictionSource
    ) => {
      if (acc.id === selectedBankAccountId) return;
      const existing = candidatesMap.get(acc.id);
      if (!existing || confidence > existing.confidence) {
        candidatesMap.set(acc.id, {
          accountId: acc.id,
          accountName: acc.name,
          glCode: acc.gl_code,
          accountGroup: acc.account_group,
          subGroup: acc.sub_group || "",
          confidence: Math.min(99, Math.max(20, Math.round(confidence))),
          reason,
          source,
        });
      }
    };

    // 0. Persistent Self-Learning Bank ML Model (trained from user's own confirmed entries!)
    if (learnedModelState) {
      const mlHits = scoreBankEntryWithMlState({
        state: learnedModelState,
        partyName: txn.partyName,
        narration: txn.narration,
        txnType: txn.type,
      });
      for (const hit of mlHits) {
        const gl =
          partyToGl.get(norm(hit.ledgerName)) ??
          (hit.glCode ? nonBankAccounts.find((a) => a.gl_code === hit.glCode) : undefined);
        if (gl) {
          addCandidate(gl, hit.confidence, hit.reason, "ML_MODEL");
        }
      }
    }

    // 1. Cash / Contra rule
    if (
      cashAccount &&
      /\b(atm\s*wdl|atm\s*cash|cash\s*withdrawal|cash\s*wdl|cash\s*dep|cash\s*deposit|cdm\b|self\s*cash|by\s*cash|to\s*cash|petty\s*cash)\b/i.test(
        queryText
      )
    ) {
      addCandidate(cashAccount, 94, "Cash deposit / ATM withdrawal (Contra)", "CONTRA_RULE");
    }

    // 2. Historical bank vouchers (highest confidence for recurring parties / vendors / customers!)
    for (const v of bankHistoryVouchers) {
      const vParty = norm(v.party_name);
      const exactPartyHit = qPartyNorm.length >= 3 && vParty === qPartyNorm;
      const subPartyHit =
        !exactPartyHit &&
        qPartyNorm.length >= 4 &&
        vParty.length >= 4 &&
        (vParty.includes(qPartyNorm) || qPartyNorm.includes(vParty)) &&
        Math.min(qPartyNorm.length, vParty.length) / Math.max(qPartyNorm.length, vParty.length) >= 0.55;

      const vNarrTokens = tokens(`${v.party_name || ""} ${v.narration || ""}`);
      let overlap = 0;
      for (const tk of vNarrTokens) {
        if (qTokens.has(tk)) overlap++;
      }

      if (!exactPartyHit && !subPartyHit && overlap < 2) continue;

      const sideMatch =
        (txn.type === "PAYMENT" && (v.voucher_type === "PAYMENT" || v.voucher_type === "BANK")) ||
        (txn.type === "RECEIPT" && (v.voucher_type === "RECEIPT" || v.voucher_type === "BANK"));
      const baseConf = exactPartyHit
        ? sideMatch
          ? 96
          : 89
        : subPartyHit
          ? sideMatch
            ? 88
            : 80
          : Math.min(86, 58 + overlap * 9 + (sideMatch ? 6 : 0));

      const vLines = linesByVoucher.get(v.id) ?? [];
      let foundFromLine = false;
      for (const jl of vLines) {
        const acc = jl.account_id ? accountById.get(jl.account_id) : undefined;
        if (!acc || acc.id === selectedBankAccountId || isBankLedger(acc) || isControlTaxLedger(acc)) continue;
        addCandidate(
          acc,
          baseConf,
          `Past ${v.voucher_type.toLowerCase()} match (${v.voucher_number})`,
          "BANK_HISTORY"
        );
        foundFromLine = true;
      }
      if (!foundFromLine && vParty && partyToGl.has(vParty)) {
        addCandidate(
          partyToGl.get(vParty)!,
          baseConf - 2,
          `Past voucher party match (${v.voucher_number})`,
          "VOUCHER_HISTORY"
        );
      }
    }

    // 3. Party Master exact/fuzzy match -> linked GL account
    if (txn.partyName && txn.partyName.trim().length >= 3) {
      for (const p of partyProfiles) {
        const sc = scoreFuzzyMatch(txn.partyName, [p.name, p.tally_original_name]);
        if (sc >= 480) {
          const gl = partyToGl.get(norm(p.name)) ?? partyToGl.get(norm(p.tally_original_name));
          if (gl) {
            const conf = sc >= 950 ? 94 : sc >= 700 ? 85 : 74;
            addCandidate(gl, conf, `Matched Party Master "${p.name}"`, "PARTY_MASTER");
          }
        }
      }
    }

    // 4. Direct fuzzy search against Chart of Accounts ledgers
    const glQuery = txn.partyName?.trim() || "";
    if (glQuery.length >= 3) {
      for (const acc of nonBankAccounts) {
        if (isControlTaxLedger(acc)) continue;
        const sc = scoreFuzzyMatch(glQuery, [acc.name, acc.tally_original_name]);
        if (sc >= 500) {
          const conf = sc >= 950 ? 92 : sc >= 750 ? 82 : 70;
          addCandidate(acc, conf, `Ledger name match "${acc.name}"`, "FUZZY_GL");
        }
      }
    } else if (txn.narration.trim().length >= 5) {
      // Check if an existing multi-word GL name appears verbatim inside narration
      const nNorm = norm(txn.narration);
      for (const acc of nonBankAccounts) {
        if (isBankLedger(acc) || isCashLedger(acc) || isControlTaxLedger(acc)) continue;
        const aNorm = norm(acc.name);
        if (aNorm.length >= 5 && nNorm.includes(aNorm)) {
          addCandidate(acc, 84, `Found ledger name "${acc.name}" in narration`, "FUZZY_GL");
        }
      }
    }

    // 5. Indian Accounting Domain Keyword Rules (bank charges, GST, TDS, salary, rent, electricity, freight, etc.)
    for (const rule of BANK_DOMAIN_RULES) {
      if (!rule.keywords.test(queryText)) continue;
      if (rule.side && rule.side !== txn.type) continue;
      const matches = nonBankAccounts.filter(
        (a) =>
          !isBankLedger(a) &&
          rule.accountMatchers.test(`${a.name} ${a.sub_group || ""}`) &&
          rule.groups.includes(a.account_group)
      );
      for (const acc of matches) {
        addCandidate(acc, 80, rule.label, "DOMAIN_RULE");
      }
    }

    const topCandidates = Array.from(candidatesMap.values())
      .sort((a, b) => b.confidence - a.confidence)
      .slice(0, 5);

    // 6. Duplicate detection against already-posted vouchers in this company
    let possibleDuplicate: BankPredictedRow["possibleDuplicate"] = null;
    const txnMs = Date.parse(txn.date);
    const refLow = (txn.refNo || "").trim().toLowerCase();
    for (const v of postedVouchers) {
      if (!["PAYMENT", "RECEIPT", "BANK", "JOURNAL", "CONTRA"].includes(v.voucher_type)) continue;
      const vAmt = Number(v.total_amount || 0);
      if (Math.abs(vAmt - Number(txn.amount || 0)) > 0.05) continue;
      const vMs = Date.parse(v.posting_date);
      const daysApart = Number.isFinite(txnMs) && Number.isFinite(vMs) ? Math.abs(txnMs - vMs) / 86400000 : 99;
      if (daysApart > 2) continue;
      const vNarr = `${v.narration || ""} ${v.party_name || ""}`.toLowerCase();
      const refHit = refLow.length >= 6 && vNarr.includes(refLow);
      const partyHit = qPartyNorm.length >= 4 && norm(v.party_name).includes(qPartyNorm);
      const stopWords = new Set(["neft", "rtgs", "imps", "upi", "bank", "transfer", "paid", "received", "from", "towards", "payment", "receipt", "pvt", "ltd", "the", "and", "for"]);
      const qToks = norm(txn.narration).split(/\s+/).filter((t) => t.length >= 4 && !stopWords.has(t));
      const vToks = new Set(norm(vNarr).split(/\s+/).filter((t) => t.length >= 4 && !stopWords.has(t)));
      const narrOverlap = qToks.filter((t) => vToks.has(t)).length;
      // Strict duplicate guard: require UTR/Ref match OR distinctive party name match OR exact same-day/same-amount + 2 narration tokens
      if (refHit || partyHit || (daysApart === 0 && Math.abs(vAmt - Number(txn.amount || 0)) <= 0.01 && narrOverlap >= 2)) {
        possibleDuplicate = {
          voucherId: v.id,
          voucherNumber: v.voucher_number,
          postingDate: v.posting_date,
          voucherType: v.voucher_type,
          partyName: v.party_name || "",
          amount: vAmt,
        };
        break;
      }
    }

    const best = topCandidates[0] ?? null;
    const matchedDomain = BANK_DOMAIN_RULES.find((r) => r.keywords.test(queryText) && (!r.side || r.side === txn.type));
    const defaultGroup: "ASSET" | "LIABILITY" | "REVENUE" | "EXPENSE" = matchedDomain
      ? matchedDomain.groups[0] === "EQUITY"
        ? "EXPENSE"
        : (matchedDomain.groups[0] as "ASSET" | "LIABILITY" | "REVENUE" | "EXPENSE")
      : txn.type === "RECEIPT"
        ? "ASSET"
        : "LIABILITY";
    const defaultSubGroup = matchedDomain
      ? matchedDomain.defaultSubGroup
      : txn.type === "RECEIPT"
        ? "Sundry Debtors"
        : "Sundry Creditors";

    if (best && best.confidence >= 60) {
      return {
        ...txn,
        rowKey,
        partyName: txn.partyName || best.accountName,
        predictedLedgerId: best.accountId,
        predictedLedgerName: best.accountName,
        predictedGlCode: best.glCode,
        predictedAccountGroup: best.accountGroup,
        predictedSubGroup: best.subGroup,
        confidence: best.confidence,
        reason: best.reason,
        source: best.source,
        suggestCreateNew: false,
        suggestedNewGroup: defaultGroup,
        suggestedNewSubGroup: defaultSubGroup,
        topCandidates,
        possibleDuplicate,
        confirmed: false,
      };
    }

    // No strong ledger match -> suggest creating a clean new Party/Expense ledger (or user can pick any existing GL)
    return {
      ...txn,
      rowKey,
      partyName: txn.partyName || "",
      predictedLedgerId: best?.accountId ?? "",
      predictedLedgerName: best?.accountName ?? txn.partyName ?? "",
      predictedGlCode: best?.glCode ?? "",
      predictedAccountGroup: best?.accountGroup ?? defaultGroup,
      predictedSubGroup: best?.subGroup ?? defaultSubGroup,
      confidence: best?.confidence ?? 0,
      reason:
        txn.partyName?.trim()
          ? `No existing GL matched "${txn.partyName}" — select existing or create new (${defaultSubGroup})`
          : "Select Party / Ledger name before confirming",
      source: "NEW_LEDGER",
      suggestCreateNew: Boolean(txn.partyName?.trim()),
      suggestedNewGroup: defaultGroup,
      suggestedNewSubGroup: defaultSubGroup,
      topCandidates,
      possibleDuplicate,
      confirmed: false,
    };
  });
}
