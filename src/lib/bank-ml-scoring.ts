export interface LearnedLedgerPattern {
  ledgerName: string;
  glCode: string;
  subGroup: string;
  txnType: "PAYMENT" | "RECEIPT";
  hits: number;
  lastUsed: string;
}

export interface BankModelEntityState {
  partyPatterns: Record<string, Record<string, LearnedLedgerPattern>>;
  tokenPatterns: Record<string, Record<string, LearnedLedgerPattern>>;
  totalConfirmations: number;
}

export interface BankModelStats {
  version: number;
  accuracyScore: number;
  samplesTrained: number;
  entityPartyPatterns: number;
  entityTokenPatterns: number;
  entityConfirmations: number;
  lastTunedAt: string;
}

export interface BankMlMatchResult {
  ledgerName: string;
  glCode: string;
  subGroup: string;
  confidence: number;
  hits: number;
  reason: string;
}

const BANK_STOP_WORDS = new Set([
  "neft", "rtgs", "imps", "upi", "transfer", "trf", "ref", "utr", "rrn",
  "chq", "cheque", "clg", "cms", "inb", "mob", "ift", "ach", "nach", "ecs",
  "txn", "payment", "receipt", "paid", "recd", "received", "deposit",
  "withdrawal", "wdl", "from", "with", "into", "bank", "india", "pvt", "ltd",
  "llp", "inc", "private", "limited", "company", "corp",
  "overseas", "international", "enterprises", "enterprise", "traders",
  "trading", "agencies", "global", "impex", "exports", "imports", "logistics",
  "industries", "services", "solutions", "stores", "lines", "line",
  "inf", "inft", "mmt", "gib", "bil", "onl", "the", "and", "for",
  "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
  "2024", "2025", "2026", "2027", "2028",
  "hdfc", "icici", "sbin", "sbi", "axis", "utib", "kotak", "kkbk",
  "pnb", "punb", "bob", "barb", "cnrb", "ubin",
]);

export function normalizeBankModelKey(s: string | null | undefined): string {
  return (s || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractDiscriminativeBankTokens(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tok of normalizeBankModelKey(text).split(" ")) {
    if (tok.length < 3) continue;
    if (/^\d+$/.test(tok)) continue;
    if (/^[a-z]{4}0[a-z0-9]{6}$/.test(tok)) continue;
    if (/^[a-z]{3,5}\d{6,}$/.test(tok)) continue;
    if (BANK_STOP_WORDS.has(tok)) continue;
    if (seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
    if (out.length >= 12) break;
  }
  return out;
}

export function scoreBankEntryWithMlState(params: {
  state: BankModelEntityState | null | undefined;
  partyName: string;
  narration: string;
  txnType: "PAYMENT" | "RECEIPT";
}): BankMlMatchResult[] {
  const { state, partyName, narration, txnType } = params;
  if (!state) return [];

  const agg = new Map<
    string,
    { ledgerName: string; glCode: string; subGroup: string; score: number; hits: number; reasons: Set<string> }
  >();

  const bumpScore = (p: LearnedLedgerPattern, weight: number, reason: string) => {
    const lk = normalizeBankModelKey(p.ledgerName);
    if (!lk) return;
    const typeBonus = p.txnType === txnType ? 1.0 : 0.72;
    const eff = weight * typeBonus;
    const cur = agg.get(lk);
    if (cur) {
      cur.score += eff;
      cur.hits = Math.max(cur.hits, p.hits);
      cur.reasons.add(reason);
    } else {
      agg.set(lk, {
        ledgerName: p.ledgerName,
        glCode: p.glCode,
        subGroup: p.subGroup,
        score: eff,
        hits: p.hits,
        reasons: new Set([reason]),
      });
    }
  };

  const normParty = normalizeBankModelKey(partyName);
  if (normParty.length >= 2 && state.partyPatterns[normParty]) {
    const bucket = state.partyPatterns[normParty];
    const totalHits = Object.values(bucket).reduce((s, p) => s + p.hits, 0) || 1;
    for (const p of Object.values(bucket)) {
      const purity = p.hits / totalHits;
      bumpScore(p, 65 * purity + Math.min(28, p.hits * 6), `ML learned party (${p.hits}× confirmed)`);
    }
  }

  if (normParty.length >= 4 && !state.partyPatterns[normParty]) {
    for (const [k, bucket] of Object.entries(state.partyPatterns)) {
      if (k.length < 4) continue;
      const lenRatio = Math.min(k.length, normParty.length) / Math.max(k.length, normParty.length);
      if (lenRatio < 0.55) continue;
      if (k.includes(normParty) || normParty.includes(k)) {
        const best = Object.values(bucket).sort((a, b) => b.hits - a.hits)[0];
        if (best) {
          bumpScore(best, 42 + Math.min(18, best.hits * 4), `ML similar party "${k}" (${best.hits}×)`);
        }
      }
    }
  }

  const toks = extractDiscriminativeBankTokens(`${partyName} ${narration}`);
  if (toks.length > 0) {
    let matchedTokCount = 0;
    for (const tok of toks) {
      const bucket = state.tokenPatterns[tok];
      if (!bucket) continue;
      matchedTokCount++;
      const totalHits = Object.values(bucket).reduce((s, p) => s + p.hits, 0) || 1;
      for (const p of Object.values(bucket)) {
        const purity = p.hits / totalHits;
        const tokWeight = (26 / Math.sqrt(Math.max(1, matchedTokCount))) * purity + Math.min(10, p.hits * 2.5);
        bumpScore(p, tokWeight, `ML keyword "${tok}" (${p.hits}×)`);
      }
    }
  }

  return Array.from(agg.values())
    .map((m) => ({
      ledgerName: m.ledgerName,
      glCode: m.glCode,
      subGroup: m.subGroup,
      confidence: Math.min(99, Math.max(35, Math.round(Math.min(99, 44 + m.score * 0.55)))),
      hits: m.hits,
      reason: Array.from(m.reasons).slice(0, 2).join(" • "),
    }))
    .filter((m) => m.confidence >= 55)
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 4);
}
