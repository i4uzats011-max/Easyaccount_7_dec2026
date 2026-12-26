export interface LedgerPivotInputRow {
  voucherType?: string | null;
  voucherSubType?: string | null;
  postingDate?: string | null;
  partyName?: string | null;
  note?: string | null;
  description?: string | null;
  dr: number;
  cr: number;
}

export interface LedgerNaturePivotRow {
  nature: string;
  count: number;
  debit: number;
  credit: number;
  grossAmount: number;
  netAmount: number;
  pctOfDebit: number;
  pctOfCredit: number;
  pctOfTotal: number;
}

export interface LedgerNaturePivotResult {
  rows: LedgerNaturePivotRow[];
  totalCount: number;
  totalDebit: number;
  totalCredit: number;
  totalGross: number;
  closingBalance: number;
  closingSide: "Dr" | "Cr";
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function classifyLedgerTransactionNature(row: LedgerPivotInputRow): string {
  const vType = String(row.voucherType || "").trim().toUpperCase();
  const sub = String(row.voucherSubType || "").trim();
  const text = `${sub} ${row.note || ""} ${row.description || ""}`.toLowerCase();

  if (vType === "PAYROLL" || /\b(salary|salaries|wages|payroll|stipend|bonus|epf|esic)\b/.test(text)) {
    return "Salary / Payroll";
  }
  if (/\bbank\s*charge|\bwire\s*fee|\bforex\s*fee|\bcard\s*charge|\blc\s*charge|\bsms\s*charge|\bneft\s*charge|\brtgs\s*charge|\b997159\b/.test(text)) {
    return "Bank Charges";
  }
  if (vType === "SALES") return "Sales";
  if (vType === "PURCHASE") return "Purchase";
  if (vType === "PAYMENT") return "Payment";
  if (vType === "RECEIPT") return "Receipt";
  if (vType === "CONTRA") return "Contra / Bank Transfer";
  if (vType === "CREDIT_NOTE") return "Credit Note";
  if (vType === "DEBIT_NOTE") return "Debit Note";
  if (vType === "EXPENSE") return "Expense";
  if (vType === "JOURNAL") {
    if (/\bimport|impg|boe\b/.test(text)) return "Import IGST (Journal)";
    if (/\brcm\b/.test(text)) return "RCM GST (Journal)";
    if (/\bitc\s*reversal/.test(text)) return "ITC Reversal (Journal)";
    if (/\bservice\s*bill|sac\b|99\d{4}/.test(text)) return "Service Bill JV";
    if (/\bgst\b|cgst|sgst|igst/.test(text)) return "GST Journal";
    if (/\binterest|loan\s*int/.test(text)) return "Interest Accrual";
    if (/\bdepreciation|\bdep\b/.test(text)) return "Depreciation";
    if (/\btds\b/.test(text)) return "TDS Journal";
    if (/\brent\b|\blease\b/.test(text)) return "Rent / Lease JV";
    if (/\badjust|round\s*off|reclass/.test(text)) return "Adjustment Journal";
    return "Journal";
  }
  if (vType === "STOCK_JOURNAL") return "Stock Journal";
  if (vType === "MANUFACTURING") return "Manufacturing";
  if (vType === "BANK") return Number(row.dr || 0) >= Number(row.cr || 0) ? "Bank Payment" : "Bank Receipt";
  return vType || "Other";
}

export function computeLedgerNaturePivot(rows: LedgerPivotInputRow[]): LedgerNaturePivotResult {
  const buckets = new Map<string, { count: number; debit: number; credit: number }>();
  let totalDebit = 0;
  let totalCredit = 0;

  for (const r of rows) {
    const nature = classifyLedgerTransactionNature(r);
    const dr = Math.max(0, Number(r.dr || 0));
    const cr = Math.max(0, Number(r.cr || 0));
    totalDebit += dr;
    totalCredit += cr;
    const cur = buckets.get(nature) ?? { count: 0, debit: 0, credit: 0 };
    cur.count += 1;
    cur.debit += dr;
    cur.credit += cr;
    buckets.set(nature, cur);
  }

  const totalGross = totalDebit + totalCredit;
  const pivotRows: LedgerNaturePivotRow[] = Array.from(buckets.entries())
    .map(([nature, b]) => {
      const gross = b.debit + b.credit;
      return {
        nature,
        count: b.count,
        debit: round2(b.debit),
        credit: round2(b.credit),
        grossAmount: round2(gross),
        netAmount: round2(b.debit - b.credit),
        pctOfDebit: totalDebit > 0 ? round2((b.debit / totalDebit) * 100) : 0,
        pctOfCredit: totalCredit > 0 ? round2((b.credit / totalCredit) * 100) : 0,
        pctOfTotal: totalGross > 0 ? round2((gross / totalGross) * 100) : 0,
      };
    })
    .sort((a, b) => b.grossAmount - a.grossAmount || b.count - a.count);

  const closingBalance = round2(totalDebit - totalCredit);
  return {
    rows: pivotRows,
    totalCount: rows.length,
    totalDebit: round2(totalDebit),
    totalCredit: round2(totalCredit),
    totalGross: round2(totalGross),
    closingBalance,
    closingSide: closingBalance >= 0 ? "Dr" : "Cr",
  };
}
