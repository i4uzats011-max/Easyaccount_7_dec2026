import { autoSelectGstLedgerABC, type GstHeadB } from "./gst-ledger-normalizer";

export interface TaxLedgerLike {
  id: string;
  name: string;
  gl_code?: string | null;
  account_group: string;
  sub_group?: string | null;
  parent_group_name?: string | null;
}

export type GstDutyHead = "IGST" | "CGST" | "SGST" | "ANY";

function normMeta(acc: TaxLedgerLike): string {
  return `${acc.name || ""} ${acc.sub_group || ""} ${acc.parent_group_name || ""}`.toLowerCase();
}

export function parseTaxRateFromLedgerName(name: string): number | null {
  const m = (name || "").match(/(\d+(?:\.\d+)?)\s*%/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

export function isOutputGstLedger(acc: TaxLedgerLike): boolean {
  const meta = normMeta(acc);
  if (/\brcm\b/i.test(meta)) return false;
  return /\boutput\b|\bgst\s+liability\b|\bliability\s+(?:i|c|s)\s*gst\b|\bout\s*(?:gst|(?:i|c|s)\s*gst|ut\s*gst|u\s*tgst)(?:\b|\d|%)|\bgstr[-\s]?1\b|\b(?:i|c|s)\s*gst\s*r1\b/i.test(meta);
}

export function isNonTransactionalGstLedger(acc: TaxLedgerLike): boolean {
  const name = (acc.name || "").toLowerCase();
  const sub = (acc.sub_group || "").toLowerCase();
  return (
    /\bgst\s*pay\b|\b(?:i\s*gst|c\s*gst|s\s*gst|ut\s*gst|u\s*tgst)\s*(?:cash|pay|r1|2b|3b)\b|\b(?:3b|2b)\s*(?:i\s*gst|c\s*gst|s\s*gst|ut\s*gst|u\s*tgst)\b|\brcm\b|\breimb|\bcalimed\b|\bclaimed\b/i.test(
      `${name} ${sub}`
    ) || /\b(?:gstr1|gst cash|3b|2b vs 3b)\b/i.test(sub)
  );
}

export function isExplicitInputCreditGstLedger(acc: TaxLedgerLike): boolean {
  if (isOutputGstLedger(acc) || isNonTransactionalGstLedger(acc)) return false;
  const meta = normMeta(acc);
  return /\binput\b|\bcredit\b|\bitc\b|\bimpg\b|\bcl\b/i.test(meta);
}

export function isGstTaxLedger(acc: TaxLedgerLike): boolean {
  if (acc.account_group !== "ASSET" && acc.account_group !== "LIABILITY") return false;
  return /\b(?:(?:i|c|s)\s*gst|ut\s*gst|u\s*tgst|gst)(?:\b|\d|%)/i.test(acc.name || "");
}

function matchesDutyHead(name: string, head: GstDutyHead): boolean {
  if (head === "ANY") return true;
  if (head === "IGST") return /\bi\s*gst(?:\b|\d|%)/i.test(name);
  if (head === "CGST") return /\bc\s*gst(?:\b|\d|%)/i.test(name);
  return /\b(?:s\s*gst|u\s*tgst|ut\s*gst)(?:\b|\d|%)/i.test(name);
}

/**
 * Filters GST tax ledgers for voucher entry dropdowns:
 * - On Purchase (`!isSales`): ONLY Credit / Input GST ledgers (never Output, never bank/party/expense ledgers).
 *   For Import Purchase (`isImport`), strictly prefers IGST Credit ledgers (never CGST/SGST).
 * - On Sales (`isSales`): prefers Output GST ledgers (never Input).
 */
export function filterTaxLedgersForMode<T extends TaxLedgerLike>(params: {
  accounts: T[];
  isSales: boolean;
  isImport: boolean;
}): T[] {
  const { accounts, isSales, isImport } = params;
  const assetOrLiab = accounts.filter(
    (a) => a.account_group === "ASSET" || a.account_group === "LIABILITY"
  );
  const gstOnly = assetOrLiab.filter((a) => isGstTaxLedger(a) && !isNonTransactionalGstLedger(a));

  if (!isSales) {
    const explicitInputAll = gstOnly.filter((a) => isExplicitInputCreditGstLedger(a));
    if (isImport) {
      const explicitInputIgst = explicitInputAll.filter((a) => /\bi\s*gst(?:\b|\d|%)/i.test(a.name));
      if (explicitInputIgst.length > 0) return explicitInputIgst;
      const neutralIgst = gstOnly.filter((a) => !isOutputGstLedger(a) && /\bi\s*gst(?:\b|\d|%)/i.test(a.name));
      if (neutralIgst.length > 0) return neutralIgst;
    }
    if (explicitInputAll.length > 0) {
      const neutralDomestic = !isImport
        ? gstOnly.filter((a) => !isOutputGstLedger(a) && !isExplicitInputCreditGstLedger(a) && /\b(?:c\s*gst|s\s*gst|i\s*gst|ut\s*gst|u\s*tgst)(?:\b|\d|%)/i.test(a.name))
        : [];
      return [...explicitInputAll, ...neutralDomestic];
    }
    const nonOutputGst = gstOnly.filter((a) => !isOutputGstLedger(a));
    if (nonOutputGst.length > 0) return nonOutputGst;
    return gstOnly.length > 0 ? gstOnly : assetOrLiab;
  }

  const explicitOutput = gstOnly.filter((a) => isOutputGstLedger(a));
  const neutralSales = gstOnly.filter((a) => !isOutputGstLedger(a) && !isExplicitInputCreditGstLedger(a));
  if (explicitOutput.length > 0) return [...explicitOutput, ...neutralSales];
  if (neutralSales.length > 0) return neutralSales;
  return gstOnly.length > 0 ? gstOnly : assetOrLiab;
}

/**
 * Picks the exact Input (Credit) or Output tax ledger ID matching transaction direction, duty head, and GST rate.
 * Note: For CGST/SGST pass the full GST rate (e.g. 18) — target half-rate (9%) is computed automatically.
 */
export function pickBestTaxLedgerId<T extends TaxLedgerLike>(params: {
  accounts: T[];
  isSales: boolean;
  isImport: boolean;
  isInterState: boolean;
  head?: GstDutyHead;
  rate?: number | null;
}): string {
  const { accounts, isSales, isImport, isInterState, rate } = params;
  const effHead: GstDutyHead =
    params.head && params.head !== "ANY"
      ? params.head
      : !isSales && isImport
        ? "IGST"
        : isInterState
          ? "IGST"
          : "CGST";
  const targetRate =
    typeof rate === "number" && Number.isFinite(rate) && rate > 0
      ? effHead === "CGST" || effHead === "SGST"
        ? Number((rate / 2).toFixed(2))
        : Number(rate.toFixed(2))
      : null;

  const modePool = filterTaxLedgersForMode({ accounts, isSales, isImport });

  // Priority 0: Exact canonical Liability/Credit Ledger match (matches ABC Company consolidated format first!)
  const targetPrefix = isSales ? "liability ledger" : "credit ledger";
  const exactNewCanon = modePool.find((acc) => {
    const nm = acc.name.trim().toLowerCase().replace(/\s+/g, " ");
    const want =
      targetRate !== null
        ? `${targetPrefix} ${effHead.toLowerCase()} ${String(Number(targetRate.toFixed(3))).replace(/\.0+$/, "")}%`
        : `${targetPrefix} ${effHead.toLowerCase()}`;
    return nm === want;
  });
  if (exactNewCanon) return exactNewCanon.id;

  // Priority 0b: Exact canonical GST A + B + C auto-select (Liability for GSTR-1/Sales, Credit for 2A/2B/Purchase/Import)
  const abcHit = autoSelectGstLedgerABC(modePool, {
    purpose: isSales ? "GSTR1" : isImport ? "IMPORT" : "GSTR2B",
    head: effHead as GstHeadB,
    ratePct: targetRate,
  });
  if (abcHit.ledger && abcHit.score >= 1000) {
    return abcHit.ledger.id;
  }

  const score = (acc: T): number => {
    const nm = acc.name || "";
    const parsedRate = parseTaxRateFromLedgerName(nm);
    let s = 0;

    if (!isSales) {
      if (isOutputGstLedger(acc)) s -= 1000;
      if (isExplicitInputCreditGstLedger(acc)) s += 200;
      if (/\bbook\b/i.test(nm)) s -= 100;
      if (/^credit\s+ledger\s+(?:i\s*gst|c\s*gst|s\s*gst|ut\s*gst|u\s*tgst)/i.test(nm.trim())) s += 260;
      else if (/^gst\s+credit\s+(?:i\s*gst|c\s*gst|s\s*gst|ut\s*gst|u\s*tgst)/i.test(nm.trim())) s += 120;
      else if (/^input\s+(?:i\s*gst|c\s*gst|s\s*gst|ut\s*gst|u\s*tgst)/i.test(nm.trim())) s += 40;
      if (/\bcredit\s+ledger\b|\bitc\b/i.test(normMeta(acc))) s += 30;
    } else {
      if (isExplicitInputCreditGstLedger(acc)) s -= 1000;
      if (isOutputGstLedger(acc)) s += 200;
      if (/\bbook\b/i.test(nm)) s -= 100;
      if (/^liability\s+ledger\s+(?:i\s*gst|c\s*gst|s\s*gst|ut\s*gst|u\s*tgst)/i.test(nm.trim())) s += 260;
      else if (/^gst\s+liability\s+(?:i\s*gst|c\s*gst|s\s*gst|ut\s*gst|u\s*tgst)/i.test(nm.trim())) s += 120;
      else if (/^output\s+(?:i\s*gst|c\s*gst|s\s*gst|ut\s*gst|u\s*tgst)/i.test(nm.trim())) s += 40;
    }

    if (matchesDutyHead(nm, effHead)) s += 150;
    else if (/\b(?:i\s*gst|c\s*gst|s\s*gst|ut\s*gst|u\s*tgst)(?:\b|\d|%)/i.test(nm)) s -= 80;

    if (targetRate !== null && parsedRate !== null) {
      if (Math.abs(parsedRate - targetRate) < 0.05) s += 320;
      else s -= 100;
    } else if (targetRate === null && parsedRate === 18 && effHead === "IGST") {
      s += 10;
    } else if (targetRate === null && parsedRate === 9 && (effHead === "CGST" || effHead === "SGST")) {
      s += 10;
    }

    if (isImport && !isSales && /\b18\s*%/.test(nm) && targetRate !== null && Math.abs(targetRate - 18) >= 0.05) {
      // slight tie-breaker when requested rate ledger (e.g. 40%) does not exist yet
      s += 5;
    }
    if (isNonTransactionalGstLedger(acc)) s -= 500;
    return s;
  };

  let best: T | null = null;
  let bestScore = -Infinity;
  for (const acc of modePool) {
    const sc = score(acc);
    if (sc > bestScore) {
      bestScore = sc;
      best = acc;
    }
  }
  return best?.id ?? "";
}

export function getDutyEligibleLedgers<T extends TaxLedgerLike>(accounts: T[]): T[] {
  const pool = accounts.filter(
    (a) => a.account_group === "ASSET" || a.account_group === "LIABILITY"
  );
  const dutyRx = /\b(?:duty|bcd|sws|caidc|custom|ice\s*gate|cess)\b/i;
  const dutyMatches = pool.filter((a) => dutyRx.test(`${a.name || ""} ${a.sub_group || ""}`));
  if (dutyMatches.length === 0) return pool;
  const rest = pool.filter((a) => !dutyRx.test(`${a.name || ""} ${a.sub_group || ""}`) && !isOutputGstLedger(a));
  return [...dutyMatches, ...rest];
}

export type GstLedgerPoolMode = "CREDIT" | "LIABILITY";

/**
 * Default GST Ledger Pool per Voucher Type:
 * - PURCHASE / DEBIT_NOTE (purchase return) -> "CREDIT" (Input ITC Credit Ledger)
 * - SALES / CREDIT_NOTE (sales return)      -> "LIABILITY" (Output Liability Ledger)
 * - JOURNAL                                 -> "CREDIT" for input/ITC/service, "LIABILITY" for output/RCM payable
 */
export function getDefaultGstPoolForVoucher(voucherType: string, isOutputHint = false): GstLedgerPoolMode {
  const vt = String(voucherType || "").toUpperCase();
  if (vt === "SALES" || vt === "CREDIT_NOTE") return "LIABILITY";
  if (vt === "PURCHASE" || vt === "DEBIT_NOTE" || vt === "EXPENSE") return "CREDIT";
  return isOutputHint ? "LIABILITY" : "CREDIT";
}

/**
 * Unified Automatic GST Component Split:
 * User picks ONLY the pool (`"CREDIT"` or `"LIABILITY"` — auto-defaulted by voucher type).
 * Distinct Input/Output 5%/12%/18%/28% IGST/CGST/SGST ledgers remain fully searchable & viewable
 * in Chart of Accounts / Trial Balance / Ledger View while routing runs automatically in the background.
 */
export function resolveAutoGstLedgerSplit<T extends TaxLedgerLike>(params: {
  accounts: T[];
  pool: GstLedgerPoolMode;
  isInterState: boolean;
  isImport?: boolean;
  rate: number;
}): {
  pool: GstLedgerPoolMode;
  supplyKind: "IGST" | "CGST_SGST";
  igstLedgerId: string;
  cgstLedgerId: string;
  sgstLedgerId: string;
  summary: string;
} {
  const isSales = params.pool === "LIABILITY";
  const isImport = !isSales && Boolean(params.isImport);
  const useIgst = params.isInterState || isImport;
  const igstLedgerId = pickBestTaxLedgerId({
    accounts: params.accounts,
    isSales,
    isImport,
    isInterState: true,
    head: "IGST",
    rate: params.rate,
  });
  const cgstLedgerId = useIgst
    ? ""
    : pickBestTaxLedgerId({
        accounts: params.accounts,
        isSales,
        isImport: false,
        isInterState: false,
        head: "CGST",
        rate: params.rate,
      });
  const sgstLedgerId = useIgst
    ? ""
    : pickBestTaxLedgerId({
        accounts: params.accounts,
        isSales,
        isImport: false,
        isInterState: false,
        head: "SGST",
        rate: params.rate,
      });

  const poolLabel = isSales ? "Liability Ledger (Output)" : "Credit Ledger (Input ITC)";
  return {
    pool: params.pool,
    supplyKind: useIgst ? "IGST" : "CGST_SGST",
    igstLedgerId,
    cgstLedgerId,
    sgstLedgerId,
    summary: useIgst
      ? `${poolLabel} → Auto IGST @ ${params.rate}%`
      : `${poolLabel} → Auto CGST @ ${(params.rate / 2).toFixed(2)}% + SGST @ ${(params.rate / 2).toFixed(2)}%`,
  };
}

export interface AutoGstTaxLineDraft {
  accountId: string;
  debit: number;
  credit: number;
  hsnCode: string;
  gstRate: number;
  isRcm: boolean;
  itemDescription: string;
  description: string;
}

/**
 * Multi-Rate Automatic GST Slab Router:
 * Groups mixed-rate line items (e.g., 5% + 12% + 18% on the same invoice) by GST slab rate
 * and automatically routes each slab to its distinct rate ledger (Input IGST/CGST/SGST <rate>%
 * for Credit Ledger Pool, or Output IGST/CGST/SGST <rate>% for Liability Ledger Pool).
 * User stays on the default Credit/Liability pool — zero manual slab picking required.
 */
export function groupTaxSlabsForAutoRouting<T extends TaxLedgerLike>(params: {
  accounts: T[];
  pool: GstLedgerPoolMode;
  isInterState: boolean;
  isImport?: boolean;
  fxRate?: number;
  fallbackLedgerId: string;
  fallbackIgstId?: string;
  fallbackCgstId?: string;
  fallbackSgstId?: string;
  rows: Array<{
    gstRate: number;
    igstAmt: number;
    cgstAmt: number;
    sgstAmt: number;
    cessAmt?: number;
    isRcm?: boolean;
    taxLedgerId?: string;
  }>;
  additionalCharges?: Array<{
    gstRate: number;
    taxAmt: number;
  }>;
}): {
  lines: AutoGstTaxLineDraft[];
  igstTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  cessTotal: number;
  slabBreakdown: Array<{ rate: number; igst: number; cgst: number; sgst: number; total: number }>;
} {
  const isSales = params.pool === "LIABILITY";
  const isImport = !isSales && Boolean(params.isImport);
  const useIgst = params.isInterState || isImport;
  const fx = params.fxRate && params.fxRate > 0 ? params.fxRate : 1;
  const prefix = isSales ? "GST Liability" : "GST Credit";
  const poolNote = isSales ? "Liability / GSTR-1" : "Credit / 2A-2B";

  const buckets = new Map<
    number,
    { igst: number; cgst: number; sgst: number; cess: number; explicitLedgerId: string }
  >();
  const ensure = (rate: number) => {
    const k = Number((Number.isFinite(rate) ? rate : 0).toFixed(2));
    let b = buckets.get(k);
    if (!b) {
      b = { igst: 0, cgst: 0, sgst: 0, cess: 0, explicitLedgerId: "" };
      buckets.set(k, b);
    }
    return b;
  };

  for (const r of params.rows) {
    if (r.isRcm) continue;
    const rate = Number(r.gstRate) || 0;
    const ig = Number(r.igstAmt || 0);
    const cg = Number(r.cgstAmt || 0);
    const sg = Number(r.sgstAmt || 0);
    const ce = Number(r.cessAmt || 0);
    if (ig <= 0 && cg <= 0 && sg <= 0 && ce <= 0) continue;
    const b = ensure(rate);
    if (useIgst) {
      b.igst += ig + cg + sg;
    } else {
      b.cgst += cg;
      b.sgst += sg;
      if (ig > 0) {
        b.cgst += ig / 2;
        b.sgst += ig / 2;
      }
    }
    b.cess += ce;
    if (!b.explicitLedgerId && r.taxLedgerId) {
      const matched = params.accounts.find((a) => a.id === r.taxLedgerId);
      const parsed = matched ? parseTaxRateFromLedgerName(matched.name) : null;
      const targetRate = useIgst ? rate : Number((rate / 2).toFixed(2));
      if (parsed !== null && Math.abs(parsed - targetRate) < 0.05) {
        b.explicitLedgerId = r.taxLedgerId;
      }
    }
  }

  for (const add of params.additionalCharges ?? []) {
    const t = Number(add.taxAmt || 0);
    if (Math.abs(t) < 0.001) continue;
    const rate = Number(add.gstRate) || 0;
    const b = ensure(rate);
    if (useIgst) {
      b.igst += t;
    } else {
      b.cgst += t / 2;
      b.sgst += t / 2;
    }
  }

  const lines: AutoGstTaxLineDraft[] = [];
  const slabBreakdown: Array<{ rate: number; igst: number; cgst: number; sgst: number; total: number }> = [];
  let igstTotal = 0;
  let cgstTotal = 0;
  let sgstTotal = 0;
  let cessTotal = 0;

  const sortedRates = Array.from(buckets.keys()).sort((a, b) => a - b);
  for (const rate of sortedRates) {
    const b = buckets.get(rate)!;
    const split = resolveAutoGstLedgerSplit({
      accounts: params.accounts,
      pool: params.pool,
      isInterState: params.isInterState,
      isImport,
      rate,
    });
    const igAmt = Number((b.igst * fx).toFixed(2));
    const cgAmt = Number((b.cgst * fx).toFixed(2));
    const sgAmt = Number((b.sgst * fx).toFixed(2));
    const ceAmt = Number((b.cess * fx).toFixed(2));

    if (useIgst && igAmt > 0) {
      lines.push({
        accountId: split.igstLedgerId || b.explicitLedgerId || params.fallbackIgstId || params.fallbackLedgerId,
        debit: isSales ? 0 : igAmt,
        credit: isSales ? igAmt : 0,
        hsnCode: "",
        gstRate: rate,
        isRcm: false,
        itemDescription: `${prefix} IGST ${rate}%`,
        description: `${prefix} IGST @ ${rate}% (Auto ${poolNote} Pool${isImport ? " - Import" : ""})`,
      });
      igstTotal = Number((igstTotal + igAmt).toFixed(2));
    } else {
      const halfRate = Number((rate / 2).toFixed(2));
      if (cgAmt > 0) {
        lines.push({
          accountId: split.cgstLedgerId || b.explicitLedgerId || params.fallbackCgstId || params.fallbackLedgerId,
          debit: isSales ? 0 : cgAmt,
          credit: isSales ? cgAmt : 0,
          hsnCode: "",
          gstRate: halfRate,
          isRcm: false,
          itemDescription: `${prefix} CGST ${halfRate}%`,
          description: `${prefix} CGST @ ${halfRate}% (Auto ${poolNote} Pool)`,
        });
        cgstTotal = Number((cgstTotal + cgAmt).toFixed(2));
      }
      if (sgAmt > 0) {
        lines.push({
          accountId: split.sgstLedgerId || params.fallbackSgstId || params.fallbackLedgerId,
          debit: isSales ? 0 : sgAmt,
          credit: isSales ? sgAmt : 0,
          hsnCode: "",
          gstRate: halfRate,
          isRcm: false,
          itemDescription: `${prefix} SGST ${halfRate}%`,
          description: `${prefix} SGST @ ${halfRate}% (Auto ${poolNote} Pool)`,
        });
        sgstTotal = Number((sgstTotal + sgAmt).toFixed(2));
      }
    }
    if (ceAmt > 0) {
      lines.push({
        accountId: params.fallbackLedgerId,
        debit: isSales ? 0 : ceAmt,
        credit: isSales ? ceAmt : 0,
        hsnCode: "",
        gstRate: 0,
        isRcm: false,
        itemDescription: `${prefix} Cess`,
        description: `${prefix} GST Cess (Auto ${poolNote} Pool)`,
      });
      cessTotal = Number((cessTotal + ceAmt).toFixed(2));
    }
    if (igAmt + cgAmt + sgAmt > 0) {
      slabBreakdown.push({
        rate,
        igst: igAmt,
        cgst: cgAmt,
        sgst: sgAmt,
        total: Number((igAmt + cgAmt + sgAmt).toFixed(2)),
      });
    }
  }

  return { lines, igstTotal, cgstTotal, sgstTotal, cessTotal, slabBreakdown };
}

export interface GstPoolLedgerEntry {
  accountId: string;
  name: string;
  glCode: string;
  head: "IGST" | "CGST" | "SGST" | "CESS" | "OTHER";
  rate: number | null;
  debit: number;
  credit: number;
  netBalance: number;
}

/**
 * Consolidated Credit Ledger (Input ITC) & Liability Ledger (Output GST) rollup:
 * Individual rate ledgers (5%, 12%, 18%, 28%) stay individually drill-downable while
 * the master pools display combined totals across all GST slabs.
 */
export function buildConsolidatedGstPoolSummary<T extends TaxLedgerLike>(
  accounts: T[],
  balancesByAccountId?: Map<string, { debit: number; credit: number }>
): {
  creditTotalNet: number;
  liabilityTotalNet: number;
  creditLedgers: GstPoolLedgerEntry[];
  liabilityLedgers: GstPoolLedgerEntry[];
} {
  const creditLedgers: GstPoolLedgerEntry[] = [];
  const liabilityLedgers: GstPoolLedgerEntry[] = [];

  for (const acc of accounts) {
    if (!isGstTaxLedger(acc) || isNonTransactionalGstLedger(acc)) continue;
    const bal = balancesByAccountId?.get(acc.id) ?? { debit: 0, credit: 0 };
    const nm = acc.name || "";
    const head: GstPoolLedgerEntry["head"] = /\bi\s*gst(?:\b|\d|%)/i.test(nm)
      ? "IGST"
      : /\bc\s*gst(?:\b|\d|%)/i.test(nm)
        ? "CGST"
        : /\b(?:s\s*gst|u\s*tgst|ut\s*gst)(?:\b|\d|%)/i.test(nm)
          ? "SGST"
          : /\bcess\b/i.test(nm)
            ? "CESS"
            : "OTHER";
    const rate = parseTaxRateFromLedgerName(nm);
    if (isOutputGstLedger(acc)) {
      liabilityLedgers.push({
        accountId: acc.id,
        name: acc.name,
        glCode: String(acc.gl_code || ""),
        head,
        rate,
        debit: bal.debit,
        credit: bal.credit,
        netBalance: Number((bal.credit - bal.debit).toFixed(2)),
      });
    } else if (isExplicitInputCreditGstLedger(acc)) {
      creditLedgers.push({
        accountId: acc.id,
        name: acc.name,
        glCode: String(acc.gl_code || ""),
        head,
        rate,
        debit: bal.debit,
        credit: bal.credit,
        netBalance: Number((bal.debit - bal.credit).toFixed(2)),
      });
    }
  }

  const sortFn = (a: GstPoolLedgerEntry, b: GstPoolLedgerEntry) =>
    (a.rate ?? 999) - (b.rate ?? 999) || a.name.localeCompare(b.name);
  creditLedgers.sort(sortFn);
  liabilityLedgers.sort(sortFn);

  return {
    creditTotalNet: Number(creditLedgers.reduce((s, l) => s + l.netBalance, 0).toFixed(2)),
    liabilityTotalNet: Number(liabilityLedgers.reduce((s, l) => s + l.netBalance, 0).toFixed(2)),
    creditLedgers,
    liabilityLedgers,
  };
}
