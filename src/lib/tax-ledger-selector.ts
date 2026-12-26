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
  return /\boutput\b|\bout\s*(?:gst|igst|cgst|sgst|utgst)\b|\bgstr[-\s]?1\b|\b(?:igst|cgst|sgst)\s*r1\b/i.test(meta);
}

export function isNonTransactionalGstLedger(acc: TaxLedgerLike): boolean {
  const name = (acc.name || "").toLowerCase();
  const sub = (acc.sub_group || "").toLowerCase();
  return (
    /\bgst\s*pay\b|\b(?:igst|cgst|sgst)\s*(?:cash|pay|r1|2b|3b)\b|\b(?:3b|2b)\s*(?:igst|cgst|sgst)\b|\brcm\b|\breimb|\bcalimed\b|\bclaimed\b/i.test(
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
  return /\b(?:i|c|s|u)?gst\b/i.test(acc.name || "");
}

function matchesDutyHead(name: string, head: GstDutyHead): boolean {
  if (head === "ANY") return true;
  if (head === "IGST") return /\bigst\b/i.test(name);
  if (head === "CGST") return /\bcgst\b/i.test(name);
  return /\bsgst|utgst\b/i.test(name);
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
      const explicitInputIgst = explicitInputAll.filter((a) => /\bigst\b/i.test(a.name));
      if (explicitInputIgst.length > 0) return explicitInputIgst;
      const neutralIgst = gstOnly.filter((a) => !isOutputGstLedger(a) && /\bigst\b/i.test(a.name));
      if (neutralIgst.length > 0) return neutralIgst;
    }
    if (explicitInputAll.length > 0) {
      const neutralDomestic = !isImport
        ? gstOnly.filter((a) => !isOutputGstLedger(a) && !isExplicitInputCreditGstLedger(a) && /\b(?:cgst|sgst|igst)\b/i.test(a.name))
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
  const score = (acc: T): number => {
    const nm = acc.name || "";
    const parsedRate = parseTaxRateFromLedgerName(nm);
    let s = 0;

    if (!isSales) {
      if (isOutputGstLedger(acc)) s -= 1000;
      if (isExplicitInputCreditGstLedger(acc)) s += 200;
      if (/\bbook\b/i.test(nm)) s -= 100;
      if (/^input\s+(?:igst|cgst|sgst)/i.test(nm.trim())) s += 40;
      if (/\bcredit\s+ledger\b|\bitc\b/i.test(normMeta(acc))) s += 30;
    } else {
      if (isExplicitInputCreditGstLedger(acc)) s -= 1000;
      if (isOutputGstLedger(acc)) s += 200;
      if (/\bbook\b/i.test(nm)) s -= 100;
      if (/^output\s+(?:igst|cgst|sgst)/i.test(nm.trim())) s += 40;
    }

    if (matchesDutyHead(nm, effHead)) s += 150;
    else if (/\b(?:igst|cgst|sgst)\b/i.test(nm)) s -= 80;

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
