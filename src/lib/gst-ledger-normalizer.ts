/**
 * GST Ledger A + B + C Normalization & Auto-Select Infrastructure (Rule #28)
 *
 * Canonical Naming Formula:
 *   A = Bucket / Purpose
 *       - "GST Liability"       -> GSTR-1 / Outward / Sales / Output / Liability
 *       - "GST Credit"          -> GSTR-2A / GSTR-2B / Inward / Purchase / Import / Input / ITC
 *       - "GST RCM Liability"   -> Reverse Charge Sec 9(3)/9(4) liability
 *       - "GST RCM Credit"      -> Reverse Charge ITC credit
 *       - "GST Cash"            -> PMT-06 Electronic Cash Ledger
 *       - "GST Blocked"         -> Sec 17(5) Blocked Credit
 *       - "GST Reversal"        -> Rule 42/43 Reversal & Reclaim
 *       - "GST IMS Pending"     -> IMS / Claiming pending ledger
 *   B = Tax Head: "CGST" | "SGST" | "UTGST" | "IGST" | "CESS"
 *   C = Normalized Rate % (e.g. "0%", "0.25%", "1.5%", "2.5%", "3%", "5%", "6%", "9%", "12%", "14%", "18%", "20%", "28%", "40%")
 *
 * Examples:
 *   "CGST 9% output"     -> "GST Liability CGST 9%"
 *   "Book CGST OUTPUT"   -> "GST Liability CGST"
 *   "CGST INPUT 9%"      -> "GST Credit CGST 9%"
 *   "Credit  SGST 9%"    -> "GST Credit SGST 9%"
 *   "IGST  18% Input"    -> "GST Credit IGST 18%"
 *   "I GST 18"           -> "GST Credit IGST 18%" (ambiguousDirection: true)
 *
 * Safety: Non-tax expense/control ledgers (Freight, Late Fee, Interest, Penalty, Mismatch)
 * are strictly excluded (isGstTaxLedger = false). Original Tally names remain preserved in
 * `tally_original_name` per Rule #22.
 */

export type GstBucketA =
  | "GST Liability"
  | "GST Credit"
  | "GST RCM Liability"
  | "GST RCM Credit"
  | "GST Cash"
  | "GST Blocked"
  | "GST Reversal"
  | "GST IMS Pending";

export type GstHeadB = "CGST" | "SGST" | "UTGST" | "IGST" | "CESS";

export type GstAutoSelectPurpose =
  | "GSTR1"
  | "SALES"
  | "OUTPUT"
  | "GSTR2A"
  | "GSTR2B"
  | "PURCHASE"
  | "IMPORT"
  | "INPUT"
  | "RCM_LIABILITY"
  | "RCM_CREDIT";

export interface GstLedgerInput {
  id?: string;
  name: string;
  account_group?: string | null;
  sub_group?: string | null;
  parent_group_name?: string | null;
  gst_duty_head?: string | null;
  gst_rate?: string | number | null;
  entity_id?: string | null;
}

export interface GstLedgerClassification {
  isGstTaxLedger: boolean;
  bucketA: GstBucketA | null;
  headB: GstHeadB | null;
  rateNum: number | null;
  rateC: string;
  tagSuffix: string;
  canonicalName: string;
  ambiguousDirection: boolean;
  confidence: "HIGH" | "MEDIUM" | "LOW";
  reason: string;
}

const NON_TAX_EXPENSE_RE =
  /\b(freight|freifght|transport|late\s*fee|interest|penalty|penality|mistach|mismatch|round|bank\s*charge|closing\s*balance|calimed|claimed\s*account|salary|rent|commission|expense|duty\s*payble|payable\s*old|refund\s*rec|suspense)\b/i;

const VALID_GST_SLABS = new Set([0, 0.125, 0.25, 1.5, 2.5, 3, 5, 6, 7.5, 9, 12, 14, 18, 20, 28, 40]);

export function formatGstRateC(rateNum: number | null | undefined): string {
  if (rateNum === null || rateNum === undefined || !Number.isFinite(rateNum)) return "";
  if (rateNum === 0) return "0%";
  const rounded = Number(rateNum.toFixed(3));
  return `${String(rounded).replace(/\.0+$/, "")}%`;
}

export function detectGstHeadB(rawName: string, dutyHead?: string | null): GstHeadB | null {
  const combined = `${dutyHead || ""} ${rawName}`.toUpperCase().replace(/\s+/g, " ");
  if (/(?:^|[^A-Z])I\s*GST(?=$|[^A-Z])|\bINTEGRATED\s*(?:GST|TAX)\b/.test(combined)) return "IGST";
  if (/(?:^|[^A-Z])C\s*GST(?=$|[^A-Z])|\bCENTRAL\s*(?:GST|TAX)\b/.test(combined)) return "CGST";
  if (/(?:^|[^A-Z])UT\s*GST(?=$|[^A-Z])|\bUNION\s*TERRITORY\s*(?:GST|TAX)\b/.test(combined)) return "UTGST";
  if (/(?:^|[^A-Z])S\s*GST(?=$|[^A-Z])|\bSTATE\s*(?:GST|TAX)\b/.test(combined)) return "SGST";
  if (/(?:^|[^A-Z])CESS(?=$|[^A-Z])|\bCOMPENSATION\s*CESS\b/.test(combined)) return "CESS";
  return null;
}

export function detectGstRateNum(rawName: string, masterRate?: string | number | null): number | null {
  const cleaned = String(rawName || "")
    .replace(/\b(?:2A|2B|3B|R1|GSTR[-\s]*\d[A-Z]?|9C|17\(5\)|42|43|9\(3\)|9\(4\)|PMT[-\s]*06|20\d{2})\b/gi, " ")
    .replace(/\s+/g, " ");

  // Priority 1: Explicit percentage (e.g. "9%", "9 %", "1.50%", "2.5%", "@18%")
  const pctMatch = cleaned.match(/(?:@\s*)?(\d{1,2}(?:\.\d{1,3})?)\s*%/);
  if (pctMatch) {
    const val = Number(pctMatch[1]);
    if (Number.isFinite(val) && val >= 0 && val <= 40) return Number(val.toFixed(3));
  }
  // Priority 2: "@ 18" without % sign
  const atMatch = cleaned.match(/@\s*(\d{1,2}(?:\.\d{1,3})?)\b/);
  if (atMatch) {
    const val = Number(atMatch[1]);
    if (Number.isFinite(val) && VALID_GST_SLABS.has(val)) return val;
  }
  // Priority 3: Standalone known GST slab after head (supports "I GST 18", "IGST18%", "CGST 9")
  const slabMatch = cleaned.match(/(?:I\s*GST|C\s*GST|S\s*GST|UT\s*GST|CESS)\s*(\d{1,2}(?:\.\d{1,2})?)\b/i);
  if (slabMatch) {
    const val = Number(slabMatch[1]);
    if (Number.isFinite(val) && VALID_GST_SLABS.has(val)) return val;
  }
  // Priority 4: Known slab prefix (e.g. "18 IGST", "1.50 CGST")
  const prefMatch = cleaned.match(/^\s*(\d{1,2}(?:\.\d{1,2})?)\s*(?:I\s*GST|C\s*GST|S\s*GST|UT\s*GST|CESS)(?=$|[^A-Z])/i);
  if (prefMatch) {
    const val = Number(prefMatch[1]);
    if (Number.isFinite(val) && VALID_GST_SLABS.has(val)) return val;
  }
  // Priority 5: Master `gst_rate` column if > 0
  const mVal = Number(masterRate || 0);
  if (Number.isFinite(mVal) && mVal > 0 && mVal <= 40) return Number(mVal.toFixed(3));
  return null;
}

export function classifyGstLedgerABC(input: GstLedgerInput): GstLedgerClassification {
  const name = String(input.name || "").trim();
  const groupText = `${input.sub_group || ""} ${input.parent_group_name || ""}`.trim();
  const accGroup = String(input.account_group || "").toUpperCase();
  const combined = `${name} | ${groupText}`;

  // Reject clear expense/non-tax ledgers even if they contain "GST"
  const isSystemElectronic =
    /^(?:GST Electronic (?:Credit|Cash|Liability)|GST ITC (?:Claiming|Reversal)|GST Blocked Credit|GST RCM (?:Electronic Credit|Liability))/i.test(name);
  if (isSystemElectronic) {
    const headB = detectGstHeadB(name, input.gst_duty_head);
    const bucketA: GstBucketA =
      /Blocked/i.test(name)
        ? "GST Blocked"
        : /Reversal/i.test(name)
          ? "GST Reversal"
          : /RCM Electronic Credit/i.test(name)
            ? "GST RCM Credit"
            : /RCM Liability/i.test(name)
              ? "GST RCM Liability"
              : /Cash Ledger/i.test(name)
                ? "GST Cash"
                : /Claiming|IMS/i.test(name)
                  ? "GST IMS Pending"
                  : /Liability Register/i.test(name)
                    ? "GST Liability"
                    : "GST Credit";
    return {
      isGstTaxLedger: true,
      bucketA,
      headB,
      rateNum: null,
      rateC: "",
      tagSuffix: "",
      canonicalName: name, // Preserve system electronic ledger name intact
      ambiguousDirection: false,
      confidence: "HIGH",
      reason: "System GST Electronic Ledger (preserved)",
    };
  }
  if (accGroup === "EXPENSE" || accGroup === "REVENUE" || NON_TAX_EXPENSE_RE.test(name)) {
    return {
      isGstTaxLedger: false,
      bucketA: null,
      headB: null,
      rateNum: null,
      rateC: "",
      tagSuffix: "",
      canonicalName: name,
      ambiguousDirection: false,
      confidence: "LOW",
      reason: "Non-tax expense, revenue, or control ledger",
    };
  }

  const headB = detectGstHeadB(name, input.gst_duty_head);
  const rateNum = detectGstRateNum(name, input.gst_rate);
  const rateC = formatGstRateC(rateNum);

  // Special statutory buckets first
  if (/\b(?:blocked\s*credit|17\s*\(\s*5\s*\))\b/i.test(combined)) {
    return {
      isGstTaxLedger: true,
      bucketA: "GST Blocked",
      headB,
      rateNum,
      rateC,
      tagSuffix: "",
      canonicalName: ["GST Blocked", headB, rateC].filter(Boolean).join(" "),
      ambiguousDirection: false,
      confidence: "HIGH",
      reason: "Sec 17(5) Blocked Credit ledger",
    };
  }
  if (/\b(?:reversal|reclaim|r42|r43)\b/i.test(combined)) {
    return {
      isGstTaxLedger: true,
      bucketA: "GST Reversal",
      headB,
      rateNum,
      rateC,
      tagSuffix: "",
      canonicalName: ["GST Reversal", headB, rateC].filter(Boolean).join(" "),
      ambiguousDirection: false,
      confidence: "HIGH",
      reason: "Rule 42/43 ITC Reversal ledger",
    };
  }
  if (/\b(?:rcm|reverse\s*charge)\b/i.test(combined)) {
    const isCredit = /\b(?:credit|input|itc|asset)\b/i.test(combined) && !/\bliab/i.test(name);
    const bucketA: GstBucketA = isCredit ? "GST RCM Credit" : "GST RCM Liability";
    return {
      isGstTaxLedger: true,
      bucketA,
      headB,
      rateNum,
      rateC,
      tagSuffix: "",
      canonicalName: [bucketA, headB, rateC].filter(Boolean).join(" "),
      ambiguousDirection: false,
      confidence: "HIGH",
      reason: `Reverse charge ${isCredit ? "credit" : "liability"} ledger`,
    };
  }
  if (/\b(?:cash\s*ledger|pmt[-\s]*06|gst\s*cash)\b/i.test(combined)) {
    return {
      isGstTaxLedger: true,
      bucketA: "GST Cash",
      headB,
      rateNum: null,
      rateC: "",
      tagSuffix: "",
      canonicalName: ["GST Cash", headB].filter(Boolean).join(" "),
      ambiguousDirection: false,
      confidence: "HIGH",
      reason: "Electronic Cash Ledger (PMT-06)",
    };
  }
  if (/\b(?:ims\s*pending|claiming)\b/i.test(combined)) {
    return {
      isGstTaxLedger: true,
      bucketA: "GST IMS Pending",
      headB,
      rateNum,
      rateC,
      tagSuffix: "",
      canonicalName: ["GST IMS Pending", headB, rateC].filter(Boolean).join(" "),
      ambiguousDirection: false,
      confidence: "HIGH",
      reason: "IMS / ITC claiming pending ledger",
    };
  }

  // Must actually have a GST head (CGST/SGST/UTGST/IGST/CESS) to participate in A+B+C rate mapping
  if (!headB) {
    return {
      isGstTaxLedger: false,
      bucketA: null,
      headB: null,
      rateNum: null,
      rateC: "",
      tagSuffix: "",
      canonicalName: name,
      ambiguousDirection: false,
      confidence: "LOW",
      reason: "No CGST/SGST/UTGST/IGST/CESS tax head detected",
    };
  }

  // Determine Bucket A (Liability for GSTR-1 vs Credit for 2A/2B) + optional reconciliation tag
  const isR1 = /\b(?:r1|gstr[-\s]*1|output|ouput|outpt|outpu|ouptut|outward|libility|liability|sales|\bll\b)\b/i.test(name) ||
    /\b(?:output\s*book|output\s*gst|liability\s*ledger|gstr1|r1)\b/i.test(groupText);
  const is2A2BInput = /\b(?:2a|2b|input|inpt|inptu|ipnut|inward|credit|itc|purchase|import|\bcl\b)\b/i.test(name) ||
    /\b(?:input\s*gst|input\s*book|credit\s*ledger|electronic\s*credit|2b|2a)\b/i.test(groupText);

  let tagSuffix = "";
  if (/\b2b\b/i.test(name)) tagSuffix = "(2B)";
  else if (/\b2a\b/i.test(name)) tagSuffix = "(2A)";
  else if (/\b3b\b/i.test(name)) tagSuffix = "(3B)";
  else if (/\br1\b/i.test(name)) tagSuffix = "(R1)";
  else if (/\bcl\b/i.test(name)) tagSuffix = "(CL)";
  else if (/\bll\b/i.test(name)) tagSuffix = "(LL)";

  let bucketA: GstBucketA;
  let ambiguousDirection = false;
  let confidence: "HIGH" | "MEDIUM" | "LOW" = "HIGH";
  let reason = "";

  if (isR1 && !is2A2BInput) {
    bucketA = "GST Liability";
    reason = "Matched GSTR-1 / Output / Liability indicator";
  } else if (is2A2BInput && !isR1) {
    bucketA = "GST Credit";
    reason = "Matched GSTR-2A/2B / Input / Credit indicator";
  } else if (isR1 && is2A2BInput) {
    // Name explicitly wins over group text (e.g. "Output CGST" mistakenly placed under "Input GST")
    const nameOut = /\b(?:output|libility|liability|r1|\bll\b)\b/i.test(name);
    bucketA = nameOut ? "GST Liability" : "GST Credit";
    confidence = "MEDIUM";
    ambiguousDirection = true;
    reason = "Both Input and Output keywords found; prioritized ledger name";
  } else {
    // Neither explicitly named — default neutral Duties & Taxes slab to GST Credit (safe for 2A/2B/Purchase) and mark ambiguous!
    bucketA = "GST Credit";
    confidence = "MEDIUM";
    ambiguousDirection = true;
    reason = "Generic rate slab without Input/Output word (review for GSTR-1 vs 2B)";
  }

  const parts = [bucketA, headB, rateC || tagSuffix].filter(Boolean);
  if (rateC && tagSuffix) parts.push(tagSuffix);
  const canonicalName = parts.join(" ");

  return {
    isGstTaxLedger: true,
    bucketA,
    headB,
    rateNum,
    rateC,
    tagSuffix,
    canonicalName,
    ambiguousDirection,
    confidence,
    reason,
  };
}

export function purposeToBucketA(purpose: GstAutoSelectPurpose): GstBucketA {
  switch (purpose) {
    case "GSTR1":
    case "SALES":
    case "OUTPUT":
      return "GST Liability";
    case "RCM_LIABILITY":
      return "GST RCM Liability";
    case "RCM_CREDIT":
      return "GST RCM Credit";
    case "GSTR2A":
    case "GSTR2B":
    case "PURCHASE":
    case "IMPORT":
    case "INPUT":
    default:
      return "GST Credit";
  }
}

export interface AutoSelectGstResult<T extends GstLedgerInput> {
  ledger: T | null;
  classification: GstLedgerClassification | null;
  score: number;
  expectedCanonical: string;
}

/**
 * Strictly auto-selects the best matching GST ledger for (A = Purpose, B = Head, C = Rate%).
 * - Exact A + B + C match always wins (score 1000+).
 * - Never picks the wrong tax head (CGST vs SGST vs IGST).
 * - Never crosses a different non-zero rate slab (e.g. 9% will NOT pick 14%!).
 * - Prefers exact direction (Liability for GSTR-1, Credit for 2A/2B/Purchase/Import).
 */
export function autoSelectGstLedgerABC<T extends GstLedgerInput>(
  accounts: T[],
  opts: {
    purpose: GstAutoSelectPurpose;
    head: GstHeadB;
    ratePct?: number | null;
    entityId?: string | null;
  }
): AutoSelectGstResult<T> {
  const wantBucket = purposeToBucketA(opts.purpose);
  const wantRate =
    opts.ratePct !== null && opts.ratePct !== undefined && Number.isFinite(Number(opts.ratePct))
      ? Number(Number(opts.ratePct).toFixed(3))
      : null;
  const wantRateC = formatGstRateC(wantRate);
  const expectedCanonical = [wantBucket, opts.head, wantRateC].filter(Boolean).join(" ");

  let best: { ledger: T; classification: GstLedgerClassification; score: number } | null = null;

  for (const acc of accounts) {
    if (opts.entityId && acc.entity_id && acc.entity_id !== opts.entityId) continue;
    const cls = classifyGstLedgerABC(acc);
    if (!cls.isGstTaxLedger || cls.headB !== opts.head) continue;

    // Strict rate guard: if caller wants a specific rate and ledger has a DIFFERENT rate, skip!
    if (wantRate !== null && cls.rateNum !== null && Math.abs(cls.rateNum - wantRate) > 0.05) {
      continue;
    }

    const exactBucket = cls.bucketA === wantBucket;
    if (!exactBucket && !cls.ambiguousDirection) {
      // Never pick an explicit Input ledger for GSTR-1 Liability (or explicit Output ledger for 2B Credit)
      continue;
    }

    const altCanonical = [
      wantBucket === "GST Liability" ? "Liability Ledger" : wantBucket === "GST Credit" ? "Credit Ledger" : wantBucket,
      opts.head,
      wantRateC,
    ].filter(Boolean).join(" ");
    let score = 0;
    if (acc.name.trim().toLowerCase() === altCanonical.toLowerCase()) score += 1300;
    else if (acc.name.trim().toLowerCase() === expectedCanonical.toLowerCase()) score += 1200;
    if (exactBucket && !cls.ambiguousDirection) score += 600;
    else if (exactBucket && cls.ambiguousDirection) score += 320;
    else score += 180;

    if (wantRate !== null && cls.rateNum !== null && Math.abs(cls.rateNum - wantRate) <= 0.05) {
      score += 400;
    } else if (cls.rateNum === null && !cls.tagSuffix) {
      score += 120; // Unrated fallback (e.g. "CGST")
    }

    // Prefer exact return tag when caller asks for GSTR-2B / 2A / GSTR-1
    if (opts.purpose === "GSTR2B" && cls.tagSuffix === "(2B)") score += 80;
    if (opts.purpose === "GSTR2A" && cls.tagSuffix === "(2A)") score += 80;
    if (opts.purpose === "GSTR1" && cls.tagSuffix === "(R1)") score += 80;

    if (!best || score > best.score) {
      best = { ledger: acc, classification: cls, score };
    }
  }

  return {
    ledger: best?.ledger ?? null,
    classification: best?.classification ?? null,
    score: best?.score ?? 0,
    expectedCanonical,
  };
}
