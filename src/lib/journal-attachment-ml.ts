export interface LearnedJournalLineTemplate {
  side: "Dr" | "Cr";
  ledgerName: string;
  glCode: string;
  ratioOfTotal: number;
  gstRate: number;
  hsnCode: string;
}

export interface LearnedJournalAttachmentPattern {
  id: string;
  fileStem: string;
  tokens: string[];
  partyName: string;
  partyGstin: string;
  nature: string;
  supplyMode: "INTRA" | "INTER" | "IMPORT";
  hsnSac: string;
  gstRate: number;
  isRcm: boolean;
  hasValueSplit: boolean;
  transactionalToTaxableRatio: number;
  lineTemplate: LearnedJournalLineTemplate[];
  hits: number;
  lastUsed: string;
  lastVoucherId: string;
}

export interface JournalAttachmentEntityState {
  patterns: Record<string, LearnedJournalAttachmentPattern>;
  tokenIndex: Record<string, string[]>;
  totalLinks: number;
}

export interface JournalAttachmentPrediction {
  pattern: LearnedJournalAttachmentPattern;
  confidence: number;
  reasons: string[];
}

export interface JournalAttachmentValidationResult {
  status: "MATCH" | "HINT" | "MISMATCH" | "NO_HISTORY";
  confidence: number;
  headline: string;
  issues: string[];
  suggestedPattern: LearnedJournalAttachmentPattern | null;
}

const STOP_WORDS = new Set([
  "pdf", "jpg", "jpeg", "png", "webp", "img", "image", "scan", "scanned", "doc",
  "document", "file", "copy", "final", "invoice", "tax", "bill", "receipt", "voucher",
  "page", "the", "and", "for", "from", "with", "pvt", "ltd", "llp", "inc", "limited",
  "private", "india", "company", "services", "service", "total", "amount", "date",
  "gst", "cgst", "sgst", "igst", "hsn", "sac", "rate", "qty", "gstin", "pan",
  "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec",
  "2024", "2025", "2026", "2027", "2028", "november", "december", "october", "january",
]);

export function normalizeDocKey(raw?: string | null): string {
  return String(raw || "")
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/i, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractAttachmentTokens(input: {
  fileName?: string | null;
  extractedText?: string | null;
  partyName?: string | null;
  narration?: string | null;
}): { fileStem: string; tokens: string[] } {
  const fileStem = normalizeDocKey(input.fileName).replace(/\b\d{4,}\b/g, "").replace(/\s+/g, " ").trim();
  const combined = `${fileStem} ${input.partyName || ""} ${input.narration || ""} ${(input.extractedText || "").slice(0, 1200)}`;
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const tok of normalizeDocKey(combined).split(" ")) {
    if (tok.length < 3) continue;
    if (/^\d+$/.test(tok)) continue;
    if (STOP_WORDS.has(tok)) continue;
    if (seen.has(tok)) continue;
    seen.add(tok);
    tokens.push(tok);
    if (tokens.length >= 20) break;
  }
  return { fileStem, tokens };
}

export function makePatternSignatureKey(input: {
  fileStem: string;
  partyName?: string | null;
  tokens: string[];
}): string {
  const p = normalizeDocKey(input.partyName);
  if (p.length >= 3) return `party:${p}`;
  if (input.fileStem.length >= 3) return `file:${input.fileStem.slice(0, 48)}`;
  return `tok:${input.tokens.slice(0, 3).sort().join("_")}`;
}

export function predictJournalFromAttachment(
  state: JournalAttachmentEntityState | null | undefined,
  query: {
    fileName?: string | null;
    extractedText?: string | null;
    partyName?: string | null;
    narration?: string | null;
  }
): JournalAttachmentPrediction[] {
  if (!state || !state.patterns) return [];
  const allPatterns = Object.values(state.patterns);
  if (allPatterns.length === 0) return [];

  const { fileStem, tokens } = extractAttachmentTokens(query);
  const normParty = normalizeDocKey(query.partyName);
  const querySet = new Set(tokens);

  const scored: JournalAttachmentPrediction[] = [];
  for (const p of allPatterns) {
    let score = 0;
    const reasons: string[] = [];
    const pParty = normalizeDocKey(p.partyName);

    if (normParty && pParty) {
      if (normParty === pParty) {
        score += 55;
        reasons.push(`Exact party match "${p.partyName}"`);
      } else if (normParty.length >= 3 && pParty.length >= 3 && (normParty.includes(pParty) || pParty.includes(normParty))) {
        score += 36;
        reasons.push(`Similar party "${p.partyName}"`);
      }
    }

    if (fileStem && p.fileStem) {
      if (fileStem === p.fileStem) {
        score += 40;
        reasons.push(`Same file template "${p.fileStem}"`);
      } else {
        const stemWords = p.fileStem.split(" ").filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
        const stemHits = stemWords.filter((w) => fileStem.includes(w));
        if (stemHits.length > 0) {
          score += Math.min(32, stemHits.length * 14);
          reasons.push(`Filename matches: ${stemHits.join(", ")}`);
        }
      }
    }

    const overlap = (p.tokens || []).filter((t) => querySet.has(t));
    if (overlap.length > 0) {
      score += Math.min(35, overlap.length * 9);
      reasons.push(`Keywords: ${overlap.slice(0, 4).join(", ")}`);
    }

    if (score >= 22) {
      score += Math.min(14, (p.hits || 1) * 3);
      reasons.push(`Learned from ${p.hits}× linked attachment(s)`);
      scored.push({
        pattern: p,
        confidence: Math.min(99, Math.round(score)),
        reasons,
      });
    }
  }

  return scored.sort((a, b) => b.confidence - a.confidence || b.pattern.hits - a.pattern.hits).slice(0, 3);
}

export function validateJournalAgainstAttachment(
  state: JournalAttachmentEntityState | null | undefined,
  query: {
    fileName?: string | null;
    extractedText?: string | null;
    partyName?: string | null;
    narration?: string | null;
  },
  draft: {
    lines: Array<{ side: "Dr" | "Cr"; ledgerName: string; gstRate?: number; hsnCode?: string }>;
    gstRate?: number;
    hasValueSplit?: boolean;
    isRcm?: boolean;
  }
): JournalAttachmentValidationResult {
  const preds = predictJournalFromAttachment(state, query);
  if (preds.length === 0) {
    return {
      status: "NO_HISTORY",
      confidence: 0,
      headline: "New attachment pattern — posting this Journal will teach the system for next time.",
      issues: [],
      suggestedPattern: null,
    };
  }
  const top = preds[0];
  const pat = top.pattern;
  const issues: string[] = [];

  // Compare primary Dr/Cr ledger names
  const patLedgers = pat.lineTemplate
    .filter((l) => !/\b(?:cgst|sgst|igst|utgst)\b/i.test(l.ledgerName))
    .map((l) => `${l.side}:${normalizeDocKey(l.ledgerName)}`);
  const draftLedgers = draft.lines
    .filter((l) => !/\b(?:cgst|sgst|igst|utgst)\b/i.test(l.ledgerName))
    .map((l) => `${l.side}:${normalizeDocKey(l.ledgerName)}`);

  const unmatchedExpected = patLedgers.filter((exp) => {
    const [, expName] = exp.split(":");
    return !draftLedgers.some((d) => {
      const [dSide, dName] = d.split(":");
      return (
        exp.startsWith(`${dSide}:`) &&
        Boolean(dName && expName) &&
        (dName === expName ||
          (dName.length >= 2 && expName.length >= 2 && (dName.includes(expName) || expName.includes(dName))))
      );
    });
  });
  if (unmatchedExpected.length > 0) {
    const readable = unmatchedExpected
      .map((u) => {
        const [side, name] = u.split(":");
        return `${side} ${name}`;
      })
      .join(", ");
    issues.push(`Ledger mismatch vs learned PDF: expected ${readable}.`);
  }

  const draftRate = Number(draft.gstRate ?? draft.lines.find((l) => (l.gstRate ?? 0) > 0)?.gstRate ?? 0);
  if (Math.abs(draftRate - pat.gstRate) >= 0.5) {
    issues.push(`GST rate differs: learned PDF used ${pat.gstRate}%, current entry has ${draftRate}%.`);
  }

  if (pat.isRcm && !draft.isRcm) {
    issues.push("Prior linked bill used Reverse Charge (RCM) — verify RCM checkbox.");
  }

  if (pat.hasValueSplit && !draft.hasValueSplit) {
    issues.push("Prior linked bill had separate Transactional vs GST Taxable Value — check if non-taxable component exists.");
  }

  if (issues.length === 0) {
    return {
      status: "MATCH",
      confidence: top.confidence,
      headline: `Matches learned PDF entry pattern (${top.confidence}%, confirmed ${pat.hits}×).`,
      issues: [],
      suggestedPattern: pat,
    };
  }
  const severity = unmatchedExpected.length > 0 || Math.abs(draftRate - pat.gstRate) >= 1 ? "MISMATCH" : "HINT";
  return {
    status: severity,
    confidence: top.confidence,
    headline:
      severity === "MISMATCH"
        ? `Check entry! Differs from learned PDF pattern "${pat.partyName || pat.fileStem}" (${top.confidence}%).`
        : `Hint from learned PDF pattern "${pat.partyName || pat.fileStem}" (${top.confidence}%).`,
    issues,
    suggestedPattern: pat,
  };
}
