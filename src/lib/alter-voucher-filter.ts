export interface AlterLineLike {
  id: string;
  account_id: string;
  debit: string | number;
  credit: string | number;
  gst_rate?: string | number | null;
  is_party_ledger?: boolean | null;
  description?: string | null;
  currency_code?: string | null;
}

export interface AlterAccountLike {
  id: string;
  name: string;
  account_group?: string | null;
  sub_group?: string | null;
  parent_group_name?: string | null;
}

export interface AlterChargeResult {
  id: string;
  accountId: string;
  kind: "CHARGE" | "DISCOUNT";
  label: string;
  amount: string;
  isTaxable: boolean;
  gstRate: string;
  useCustomTaxable: false;
  customTaxableValue: "";
}

function normPartyName(s: string | null | undefined): string {
  return String(s || "")
    .toLowerCase()
    .replace(/\b(m\/s|pvt|private|ltd|limited|llp|inc|co|company|traders|enterprises)\b/g, " ")
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

function isPartyControlAccount(acc: AlterAccountLike): boolean {
  const grp = `${acc.sub_group || ""} ${acc.parent_group_name || ""}`.toLowerCase();
  return /sundry\s*debtor|sundry\s*creditor|accounts?\s*receivable|accounts?\s*payable|trade\s*receivable|trade\s*payable|party\s*ledger/.test(grp);
}

/**
 * Safely extracts ONLY genuine Additional Charges / Discounts when opening a saved
 * Sales / Purchase voucher in Alter Mode.
 * Prevents the classic bug where a Party Credit line (slight name mismatch or missing
 * partyLower match), TDS/TCS payable line, or non-"Purchase"-named main Expense ledger
 * leaks into `additionalLedgers` as a negative `DISCOUNT`, collapsing Grand Total to ₹0.00.
 */
export function extractSafeAlterAdditionalLedgers(params: {
  isSales: boolean;
  isPartyDebit?: boolean;
  alteringLines: AlterLineLike[];
  accounts: AlterAccountLike[];
  partyName: string;
  itemLedgerIds: Set<string>;
  voucherTaxableAmount: number;
  isForeignImport: boolean;
  fxRate: number;
  skipBoeDutyLines: boolean;
}): {
  charges: AlterChargeResult[];
  boeBcdSum: number;
  boeSwsSum: number;
  boeCaidcSum: number;
  boeFineSum: number;
  boeIgstSum: number;
  boeDutyPayableSum: number;
} {
  const {
    isSales,
    isPartyDebit = isSales,
    alteringLines,
    accounts,
    partyName,
    itemLedgerIds,
    voucherTaxableAmount,
    isForeignImport,
    fxRate,
    skipBoeDutyLines,
  } = params;

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  const partyExact = (partyName || "").trim().toLowerCase();
  const partyNorm = normPartyName(partyName);

  // If inventory lines had blank accounting_ledger_id, detect the main Purchase/Sales line
  // by matching voucher taxable_amount on the expected side so it isn't double-counted.
  let skippedPrimaryFallback = false;
  const charges: AlterChargeResult[] = [];
  let boeBcdSum = 0;
  let boeSwsSum = 0;
  let boeCaidcSum = 0;
  let boeFineSum = 0;
  let boeIgstSum = 0;
  let boeDutyPayableSum = 0;

  for (let idx = 0; idx < alteringLines.length; idx++) {
    const jl = alteringLines[idx];
    const acc = accountById.get(jl.account_id);
    const dr = Number(jl.debit || 0);
    const cr = Number(jl.credit || 0);
    const amtInr = Math.max(dr, cr);
    if (amtInr <= 0) continue;

    // 1. Always skip explicit party control lines (fixes Party Credit turning into -DISCOUNT!)
    if (jl.is_party_ledger) continue;

    // 2. Never fall back to narration text when account is missing from chartOfAccounts
    if (!acc) continue;

    const accName = acc.name.trim();
    const descLower = accName.toLowerCase();
    const accNorm = normPartyName(accName);

    // 3. Skip party ledger by exact name, normalized fuzzy match, or Sundry Debtor/Creditor group
    if (partyExact && descLower === partyExact) continue;
    if (partyNorm && accNorm && (accNorm === partyNorm || accNorm.includes(partyNorm) || partyNorm.includes(accNorm))) {
      // Only skip if it isn't a genuine freight/discount/charge ledger
      if (!/\b(freight|transport|cartage|packing|discount|loading|unloading|courier|insurance|handling)\b/i.test(accName)) {
        continue;
      }
    }
    if (isPartyControlAccount(acc)) continue;

    // 4. Skip ANY ledger referenced directly by inventory lines (even if not named "Purchase"/"Sales")
    if (itemLedgerIds.has(jl.account_id)) continue;

    // 5. Handle BOE duty, fine, interest & typo variants (mined from 36,675 real Tally XML vouchers)
    if (skipBoeDutyLines && !isSales) {
      if (/\b(?:bcd|basic\s*custom|bcd\s*add)\b/i.test(accName) && !/fine/i.test(accName)) {
        boeBcdSum += dr > 0 ? dr : amtInr;
        continue;
      }
      if (/\bsws\b|social\s*welfare/i.test(accName)) {
        boeSwsSum += dr > 0 ? dr : amtInr;
        continue;
      }
      if (/\b(c?aidc)\b|agriculture\s*infra|other\s*custom|\badd\b/i.test(accName)) {
        boeCaidcSum += dr > 0 ? dr : amtInr;
        continue;
      }
      if (/duty\s*paya?ble|custom\s*duty\s*paya?ble/i.test(accName)) {
        boeDutyPayableSum += cr > 0 ? cr : amtInr;
        continue;
      }
      if (/fine\s*amount|bcd\s*fine|^fine$|interest\s*on\s*custom|bcd\s*int|^int\s*bcd/i.test(accName)) {
        boeFineSum += dr > 0 ? dr : amtInr;
        continue;
      }
      if (/\bi\s*gst(?:\b|\d|%)/i.test(accName)) {
        boeIgstSum += dr > 0 ? dr : amtInr;
        continue;
      }
    }

    // 6. Skip GST, Cess, TDS, TCS, Round Off & Duties & Taxes control ledgers
    if (/\b(?:c\s*gst|s\s*gst|i\s*gst|ut\s*gst|u\s*tgst|cess|round\s*off|roundoff|tds|tcs)(?:\b|\d|%|\$)/i.test(accName)) continue;
    if (/duties?\s*&\s*taxes|tax\s*payable/i.test(`${acc.sub_group || ""} ${acc.parent_group_name || ""}`)) continue;

    // 7. When inventory lines lacked accounting_ledger_id, skip the primary Purchase/Sales/Return taxable line once
    if (itemLedgerIds.size === 0 && !skippedPrimaryFallback && voucherTaxableAmount > 0) {
      const expectedSideAmt = isPartyDebit ? cr : dr;
      const expectedGrp = isSales ? "REVENUE" : "EXPENSE";
      if (
        expectedSideAmt > 0 &&
        Math.abs(expectedSideAmt - voucherTaxableAmount) <= 1 &&
        (acc.account_group === expectedGrp || /purchase|sales|return|import|export|trading|raw\s*material/i.test(accName))
      ) {
        skippedPrimaryFallback = true;
        continue;
      }
    }

    // 8. Also skip secondary main-group party/balance-sheet control credit on Purchase/CN or debit on Sales/DN
    if (!isPartyDebit && cr > 0 && (acc.account_group === "LIABILITY" || acc.account_group === "ASSET")) {
      if (!/discount|rebate|credit\s*note|round/i.test(accName)) continue;
    }
    if (isPartyDebit && dr > 0 && (acc.account_group === "ASSET" || acc.account_group === "LIABILITY")) {
      if (!/discount|rebate|round/i.test(accName)) continue;
    }

    const isCharge = isPartyDebit ? cr > 0 : dr > 0;
    const jlCurr = (jl.currency_code || "INR").trim().toUpperCase();
    const amtDisplay =
      isForeignImport && fxRate > 0 && Math.abs(fxRate - 1) > 1e-6 && jlCurr !== "INR"
        ? Number((amtInr / fxRate).toFixed(2))
        : amtInr;

    charges.push({
      id: `alt_chg_${idx}_${jl.id}`,
      accountId: jl.account_id,
      kind: isCharge ? "CHARGE" : "DISCOUNT",
      label: accName,
      amount: String(amtDisplay),
      isTaxable: Number(jl.gst_rate || 0) > 0,
      gstRate: String(Number(jl.gst_rate || 0)),
      useCustomTaxable: false,
      customTaxableValue: "",
    });
  }

  return { charges, boeBcdSum, boeSwsSum, boeCaidcSum, boeFineSum, boeIgstSum, boeDutyPayableSum };
}
