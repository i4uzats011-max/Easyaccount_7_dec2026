export interface InvoiceSeriesPrediction {
  nextNumber: string;
  pattern: string;
  basedOnLatest: string | null;
  confidence: number;
  reason: string;
}

interface ParsedTokenTemplate {
  raw: string;
  /** Literal skeleton with `{#i}` placeholders for numeric slots, e.g. `TC/{#0}/26-27`. */
  parts: string[];
  nums: number[];
  widths: number[];
  skeleton: string;
  /** Optional raw FY-like tokens preserved without incrementing. */
  isFyPairAt: boolean[];
}

function tokenizeVoucherNumber(raw: string): ParsedTokenTemplate | null {
  const clean = String(raw || "").trim();
  if (!clean) return null;

  // Split preserving numeric runs vs literal text
  const parts: string[] = [];
  const nums: number[] = [];
  const widths: number[] = [];
  const isFyPairAt: boolean[] = [];

  const rx = /(\d+)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(clean)) !== null) {
    const start = m.index;
    const digits = m[1];
    parts.push(clean.slice(last, start));
    nums.push(Number(digits));
    widths.push(digits.length);
    isFyPairAt.push(false);
    last = start + digits.length;
  }
  parts.push(clean.slice(last));

  if (nums.length === 0) return null;

  // Detect Indian FY pairs like "26-27", "2026-27", or reversed "2027-26"/"27-26", or standalone 4-digit year "2026"/"2027"
  for (let i = 0; i < nums.length; i++) {
    const val = nums[i];
    const w = widths[i];
    const nextSep = parts[i + 1] || "";
    const prevSep = parts[i] || "";
    if (i + 1 < nums.length && (nextSep === "-" || nextSep === "/")) {
      const nextVal = nums[i + 1];
      if (
        (w === 2 && widths[i + 1] === 2 && (nextVal === val + 1 || nextVal === val - 1) && val >= 15 && val <= 45) ||
        (w === 4 && widths[i + 1] === 2 && (nextVal === (val % 100) + 1 || nextVal === (val % 100) - 1) && val >= 2015 && val <= 2045)
      ) {
        isFyPairAt[i] = true;
        isFyPairAt[i + 1] = true;
      }
    }
    if (w === 4 && val >= 2015 && val <= 2045 && (prevSep.endsWith("/") || prevSep.endsWith("-") || nextSep.startsWith("/") || nextSep.startsWith("-"))) {
      // Only treat as fixed year if another numeric slot exists
      if (nums.length > 1) {
        isFyPairAt[i] = true;
      }
    }
  }

  const skeleton = parts
    .map((lit, i) => (i < nums.length ? `${lit}{#}` : lit))
    .join("");

  return { raw: clean, parts, nums, widths, skeleton, isFyPairAt };
}

function digitsPad(n: number, width: number): string {
  const s = String(Math.max(0, Math.floor(n)));
  return s.length >= width ? s : s.padStart(width, "0");
}

function rebuildWithIncrement(tpl: ParsedTokenTemplate, slotIdx: number, nextVal: number, minWidth: number): string {
  let out = "";
  for (let i = 0; i < tpl.nums.length; i++) {
    out += tpl.parts[i];
    if (i === slotIdx) {
      out += digitsPad(nextVal, Math.max(tpl.widths[i], minWidth));
    } else {
      out += digitsPad(tpl.nums[i], tpl.widths[i]);
    }
  }
  out += tpl.parts[tpl.parts.length - 1];
  return out;
}

/**
 * Intelligent Invoice Series Maintenance Agent.
 * Inspects historical voucher numbers and automatically detects the active format
 * (e.g. `INV/78` -> `INV/79`, `ABC/26-27/0042` -> `ABC/26-27/0043`, `SI/078/26-27` -> `SI/079/26-27`),
 * identifies WHICH numeric slot is the running sequence (never bumping FY `26-27` or year `2026`),
 * preserves exact separators & zero-padding, and guarantees no collision with existing vouchers.
 */
export function predictNextInvoiceSeriesNumber(params: {
  vouchers: Array<{ voucher_number: string; voucher_type?: string | null; posting_date?: string | null }>;
  voucherType?: "SALES" | "PURCHASE" | string;
  preferredPrefix?: string;
  separator?: "/" | "-" | "";
  startNumber?: number;
}): InvoiceSeriesPrediction {
  const cleanPrefix = (params.preferredPrefix || "INV").trim().toUpperCase();
  const sep = params.separator ?? "-";
  const startNo = Number.isFinite(params.startNumber) ? Math.max(1, Math.floor(params.startNumber!)) : 1;

  const allExisting = new Set(
    params.vouchers
      .map((v) => String(v.voucher_number || "").trim().toUpperCase())
      .filter(Boolean)
  );

  // Filter to matching voucher type first (falls back to all if type omitted)
  const scoped = params.voucherType
    ? params.vouchers.filter((v) => !v.voucher_type || v.voucher_type.toUpperCase() === params.voucherType!.toUpperCase())
    : params.vouchers;

  // Prefer vouchers sharing the selected prefix when at least one exists; otherwise learn dominant format
  const prefixNorm = cleanPrefix.replace(/[^A-Z0-9]/g, "");
  const prefixMatched = scoped.filter((v) => {
    const vn = String(v.voucher_number || "").trim().toUpperCase();
    return vn.startsWith(cleanPrefix) || (prefixNorm && vn.replace(/[^A-Z0-9]/g, "").startsWith(prefixNorm));
  });
  const pool = prefixMatched.length > 0 ? prefixMatched : scoped;

  // Sort most recent first so dominant current-format template wins
  const ordered = [...pool].sort((a, b) =>
    String(b.posting_date || "").localeCompare(String(a.posting_date || ""))
  );

  const parsedList = ordered
    .map((v) => tokenizeVoucherNumber(v.voucher_number))
    .filter((p): p is ParsedTokenTemplate => Boolean(p));

  if (parsedList.length === 0) {
    return {
      nextNumber: `${cleanPrefix}${sep}${digitsPad(startNo, 3)}`,
      pattern: `${cleanPrefix}${sep}###`,
      basedOnLatest: null,
      confidence: 0.6,
      reason: "No prior invoices found — initialized from series prefix.",
    };
  }

  // Group by exact structural skeleton (e.g. `TC/{#}`, `TC/{#}/26-27`, `ABC/{#}-{#}/{#}`)
  // Keep fixed FY-like segments grouped together so old FYs don't skew active FY sequence
  const groups = new Map<string, ParsedTokenTemplate[]>();
  for (const p of parsedList) {
    const groupKey = p.parts
      .map((lit, i) => {
        if (i >= p.nums.length) return lit;
        return p.isFyPairAt[i] ? `${lit}${digitsPad(p.nums[i], p.widths[i])}` : `${lit}{#}`;
      })
      .join("");
    const arr = groups.get(groupKey) ?? [];
    arr.push(p);
    groups.set(groupKey, arr);
  }

  // Pick the group used by the most recent voucher (break ties by count)
  let bestKey = "";
  let bestGroup: ParsedTokenTemplate[] = [];
  for (const [k, arr] of groups.entries()) {
    if (bestGroup.length === 0 || arr.length > bestGroup.length) {
      bestKey = k;
      bestGroup = arr;
    }
  }
  const latestTpl = parsedList[0];
  const latestGroupKey = latestTpl.parts
    .map((lit, i) => (i >= latestTpl.nums.length ? lit : latestTpl.isFyPairAt[i] ? `${lit}${digitsPad(latestTpl.nums[i], latestTpl.widths[i])}` : `${lit}{#}`))
    .join("");
  const latestGroup = groups.get(latestGroupKey);
  if (latestGroup && latestGroup.length >= Math.min(2, bestGroup.length)) {
    bestKey = latestGroupKey;
    bestGroup = latestGroup;
  }

  // Determine WHICH numeric slot is the running sequence number
  const sample = bestGroup[0];
  const candidateSlots: number[] = [];
  for (let i = 0; i < sample.nums.length; i++) {
    if (!sample.isFyPairAt[i]) candidateSlots.push(i);
  }
  const slotsToCheck = candidateSlots.length > 0 ? candidateSlots : [sample.nums.length - 1];

  let chosenSlot = slotsToCheck[slotsToCheck.length - 1];
  if (slotsToCheck.length > 1 && bestGroup.length > 1) {
    // Pick the slot with the highest number of distinct incrementing values
    let bestDistinct = -1;
    for (const si of slotsToCheck) {
      const distinct = new Set(bestGroup.map((g) => g.nums[si])).size;
      if (distinct > bestDistinct || (distinct === bestDistinct && si > chosenSlot)) {
        bestDistinct = distinct;
        chosenSlot = si;
      }
    }
  }

  let maxVal = 0;
  let maxWidth = sample.widths[chosenSlot] || 1;
  for (const g of bestGroup) {
    const v = g.nums[chosenSlot] ?? 0;
    if (Number.isFinite(v) && v > maxVal) maxVal = v;
    if ((g.widths[chosenSlot] ?? 0) > maxWidth) maxWidth = g.widths[chosenSlot];
  }

  let nextSeq = Math.max(maxVal + 1, startNo);
  let candidate = rebuildWithIncrement(sample, chosenSlot, nextSeq, maxWidth);
  let guard = 0;
  while (allExisting.has(candidate.toUpperCase()) && guard < 10000) {
    nextSeq++;
    candidate = rebuildWithIncrement(sample, chosenSlot, nextSeq, maxWidth);
    guard++;
  }

  const pattern = sample.parts
    .map((lit, i) => {
      if (i >= sample.nums.length) return lit;
      if (sample.isFyPairAt[i]) return `${lit}${digitsPad(sample.nums[i], sample.widths[i])}`;
      if (i === chosenSlot) return `${lit}${"#".repeat(maxWidth)}`;
      return `${lit}${digitsPad(sample.nums[i], sample.widths[i])}`;
    })
    .join("");

  return {
    nextNumber: candidate,
    pattern,
    basedOnLatest: sample.raw,
    confidence: prefixMatched.length > 0 ? 0.96 : 0.85,
    reason: `Auto-learned series "${bestKey}" from ${bestGroup.length} invoice(s) (latest: ${sample.raw}).`,
  };
}

/**
 * Smart Party-Specific Purchase/Note Invoice Number Predictor.
 * Remembers each party's exact bill numbering format (e.g. `ABCD/2027-26/001` -> `ABCD/2027-26/002`,
 * `PLS/26-27/4365` -> `PLS/26-27/4366`, `TI-099` -> `TI-100`, `26-27/1956` -> `26-27/1957`)
 * without bumping FY segments, preserving zero-padding & separators, and avoiding duplicates
 * for that party so the user only needs to tweak 1–2 characters when entering bills.
 */
export function predictNextPartyBillNumber(params: {
  partyName: string;
  vouchers: Array<{
    voucher_type?: string | null;
    party_name?: string | null;
    supplier_invoice_no?: string | null;
    voucher_number?: string | null;
    posting_date?: string | null;
    created_at?: string | Date | null;
  }>;
  voucherType?: string;
}): InvoiceSeriesPrediction | null {
  const partyNorm = String(params.partyName || "").trim().toLowerCase();
  if (!partyNorm) return null;

  const targetType = String(params.voucherType || "PURCHASE").toUpperCase();
  const allowedTypes =
    targetType === "PURCHASE"
      ? new Set(["PURCHASE", "EXPENSE"])
      : new Set([targetType]);

  const matching = params.vouchers
    .filter((v) => {
      const vt = String(v.voucher_type || "").toUpperCase();
      if (vt && !allowedTypes.has(vt)) return false;
      return String(v.party_name || "").trim().toLowerCase() === partyNorm;
    })
    .filter((v) => String(v.supplier_invoice_no || "").trim() !== "")
    .sort((a, b) => {
      const dCmp = String(b.posting_date || "").localeCompare(String(a.posting_date || ""));
      if (dCmp !== 0) return dCmp;
      return String(b.created_at || "").localeCompare(String(a.created_at || ""));
    });

  if (matching.length === 0) return null;

  const existingBills = new Set(
    matching.map((v) => String(v.supplier_invoice_no || "").trim().toUpperCase())
  );
  const latestRaw = String(matching[0].supplier_invoice_no || "").trim();
  const tpl = tokenizeVoucherNumber(latestRaw);
  if (!tpl) {
    return {
      nextNumber: latestRaw,
      pattern: latestRaw,
      basedOnLatest: latestRaw,
      confidence: 0.55,
      reason: `No numeric sequence in last party bill "${latestRaw}" — kept as editable template.`,
    };
  }

  const candidateSlots: number[] = [];
  for (let i = 0; i < tpl.nums.length; i++) {
    if (!tpl.isFyPairAt[i]) candidateSlots.push(i);
  }
  const chosenSlot =
    candidateSlots.length > 0
      ? candidateSlots[candidateSlots.length - 1]
      : tpl.nums.length - 1;

  // Match all party bills sharing the exact skeleton (preserving FY token) so sequence jumps past max used
  const makeGroupKey = (t: ParsedTokenTemplate) =>
    t.parts
      .map((lit, i) => {
        if (i >= t.nums.length) return lit;
        return t.isFyPairAt[i] ? `${lit}${digitsPad(t.nums[i], t.widths[i])}` : `${lit}{#}`;
      })
      .join("");
  const latestKey = makeGroupKey(tpl);
  let maxSeq = tpl.nums[chosenSlot] ?? 0;
  let maxWidth = tpl.widths[chosenSlot] || 1;
  for (const v of matching) {
    const parsed = tokenizeVoucherNumber(String(v.supplier_invoice_no || ""));
    if (!parsed || makeGroupKey(parsed) !== latestKey) continue;
    if ((parsed.nums[chosenSlot] ?? 0) > maxSeq) maxSeq = parsed.nums[chosenSlot];
    if ((parsed.widths[chosenSlot] ?? 0) > maxWidth) maxWidth = parsed.widths[chosenSlot];
  }

  let nextSeq = maxSeq + 1;
  let candidate = rebuildWithIncrement(tpl, chosenSlot, nextSeq, maxWidth);
  let guard = 0;
  while (existingBills.has(candidate.toUpperCase()) && guard < 10000) {
    nextSeq++;
    candidate = rebuildWithIncrement(tpl, chosenSlot, nextSeq, maxWidth);
    guard++;
  }

  const pattern = tpl.parts
    .map((lit, i) => {
      if (i >= tpl.nums.length) return lit;
      if (i === chosenSlot) return `${lit}${"#".repeat(maxWidth)}`;
      return `${lit}${digitsPad(tpl.nums[i], tpl.widths[i])}`;
    })
    .join("");

  return {
    nextNumber: candidate,
    pattern,
    basedOnLatest: latestRaw,
    confidence: 0.94,
    reason: `Smart party format learned from "${latestRaw}"`,
  };
}
