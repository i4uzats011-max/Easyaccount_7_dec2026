import { resolveAutoGstLedgerSplit, type GstLedgerPoolMode, type TaxLedgerLike } from "./tax-ledger-selector";

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export type CreditNoteReason =
  | "SALES_RETURN_PHYSICAL"
  | "VALUE_REDUCTION_PRICE_DIFF"
  | "SUPPLIER_PRICE_ESCALATION_PURCHASE"
  | "COMMERCIAL_CN_NO_GST";

export type DebitNoteReason =
  | "PURCHASE_RETURN_PHYSICAL"
  | "VALUE_REDUCTION_SUPPLIER"
  | "UPWARD_PRICE_REVISION_SALES"
  | "COMMERCIAL_DN_NO_GST";

export type NoteReasonCode = CreditNoteReason | DebitNoteReason;

export interface NoteReasonMeta {
  code: NoteReasonCode;
  noteType: "CREDIT_NOTE" | "DEBIT_NOTE";
  label: string;
  affectsInventory: "IN" | "OUT" | "NONE";
  reversesGst: boolean;
  ledgerPool: GstLedgerPoolMode | "NONE";
  gstSection: string;
  description: string;
}

export const CREDIT_DEBIT_NOTE_CATALOG: NoteReasonMeta[] = [
  {
    code: "SALES_RETURN_PHYSICAL",
    noteType: "CREDIT_NOTE",
    label: "Sales Return (Physical Goods Back)",
    affectsInventory: "IN",
    reversesGst: true,
    ledgerPool: "LIABILITY",
    gstSection: "GSTR-1 Table 9B (CDNR/CDNUR) — Sec 34(1)",
    description: "Goods physically received back: restores stock (IN), reverses Sales & Output Liability Ledger.",
  },
  {
    code: "VALUE_REDUCTION_PRICE_DIFF",
    noteType: "CREDIT_NOTE",
    label: "Value Reduction / Damage / Price Diff (No Stock Return)",
    affectsInventory: "NONE",
    reversesGst: true,
    ledgerPool: "LIABILITY",
    gstSection: "GSTR-1 Table 9B (CDNR/CDNUR) — Sec 34(1)",
    description: "Reduces invoice value due to damaged goods, shortage, or agreed price discount. Stock unchanged; reverses Output Liability Ledger.",
  },
  {
    code: "SUPPLIER_PRICE_ESCALATION_PURCHASE",
    noteType: "CREDIT_NOTE",
    label: "Purchase Rate Increase / Supplementary Note (Supplier Raised Price)",
    affectsInventory: "NONE",
    reversesGst: true,
    ledgerPool: "CREDIT",
    gstSection: "GSTR-2B / GSTR-3B Table 4(A) Additional ITC — Sec 34(3)",
    description:
      "Supplier raises rate/price on an earlier purchase bill: debits Purchase Price Revision & Input Credit GST, credits Supplier (increases payable). Note: under GST law, supplier issues a Debit Note for upward price revision.",
  },
  {
    code: "COMMERCIAL_CN_NO_GST",
    noteType: "CREDIT_NOTE",
    label: "Commercial / Financial Credit Note (No GST Reversal)",
    affectsInventory: "NONE",
    reversesGst: false,
    ledgerPool: "NONE",
    gstSection: "Outside GST (No CDNR Impact)",
    description: "Post-sale incentive or time-barred claim (>30 Nov limit): pure accounting credit without reversing GST.",
  },
  {
    code: "PURCHASE_RETURN_PHYSICAL",
    noteType: "DEBIT_NOTE",
    label: "Purchase Return (Physical Goods Sent Back)",
    affectsInventory: "OUT",
    reversesGst: true,
    ledgerPool: "CREDIT",
    gstSection: "GSTR-3B Table 4(B) ITC Reversal — Sec 34(3)",
    description: "Goods physically dispatched back to vendor: deducts stock (OUT), reverses Purchase & Input Credit Ledger.",
  },
  {
    code: "VALUE_REDUCTION_SUPPLIER",
    noteType: "DEBIT_NOTE",
    label: "Supplier Value Reduction / Damage Claim (No Stock Return)",
    affectsInventory: "NONE",
    reversesGst: true,
    ledgerPool: "CREDIT",
    gstSection: "GSTR-3B Table 4(B) ITC Reversal",
    description: "Deduction on supplier bill for quality/shortage/damage without physical return. Stock unchanged; reverses Input Credit Ledger.",
  },
  {
    code: "UPWARD_PRICE_REVISION_SALES",
    noteType: "DEBIT_NOTE",
    label: "Sales Supplementary Debit Note (Price Escalation)",
    affectsInventory: "NONE",
    reversesGst: true,
    ledgerPool: "LIABILITY",
    gstSection: "GSTR-1 Table 9B (CDNR Debit Note) — Sec 34(3)",
    description: "Seller charges additional price/freight on earlier invoice. Adds to Output Liability Ledger.",
  },
  {
    code: "COMMERCIAL_DN_NO_GST",
    noteType: "DEBIT_NOTE",
    label: "Commercial / Financial Debit Note (No GST)",
    affectsInventory: "NONE",
    reversesGst: false,
    ledgerPool: "NONE",
    gstSection: "Outside GST (No Return Impact)",
    description: "Pure interest/penalty/rebate debit note without GST adjustment.",
  },
];

export interface ComputedNoteLine {
  side: "Dr" | "Cr";
  label: string;
  accountId: string;
  amount: number;
}

export interface ComputedCreditDebitNote {
  meta: NoteReasonMeta;
  taxableValue: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  gstTotal: number;
  grossTotal: number;
  stockDirection: "IN" | "OUT" | "NONE";
  autoGstRouting: ReturnType<typeof resolveAutoGstLedgerSplit> | null;
  lines: ComputedNoteLine[];
  balanced: boolean;
}

export function buildCreditOrDebitNote(input: {
  reason: NoteReasonCode;
  taxableValue: number;
  gstRate: number;
  isInterState: boolean;
  isImport?: boolean;
  partyLedgerId: string;
  baseLedgerId: string;
  partyName: string;
  accounts: TaxLedgerLike[];
}): ComputedCreditDebitNote {
  const meta = CREDIT_DEBIT_NOTE_CATALOG.find((c) => c.code === input.reason);
  if (!meta) {
    throw new Error(`Unsupported credit/debit note reason code: ${String(input.reason)}`);
  }
  const taxable = Math.max(0, round2(input.taxableValue));
  const rawRate = Number(input.gstRate || 0);
  const rate = meta.reversesGst && Number.isFinite(rawRate) ? Math.min(100, Math.max(0, rawRate)) : 0;
  const useIgst = input.isInterState || Boolean(input.isImport);

  const gstTotal = rate > 0 ? round2((taxable * rate) / 100) : 0;
  const igstAmount = useIgst ? gstTotal : 0;
  const cgstAmount = useIgst ? 0 : round2(gstTotal / 2);
  const sgstAmount = useIgst ? 0 : round2(gstTotal - cgstAmount);
  const grossTotal = round2(taxable + igstAmount + cgstAmount + sgstAmount);

  const routing =
    meta.ledgerPool !== "NONE" && rate > 0
      ? resolveAutoGstLedgerSplit({
          accounts: input.accounts,
          pool: meta.ledgerPool,
          isInterState: input.isInterState,
          isImport: input.isImport,
          rate,
        })
      : null;

  const lines: ComputedNoteLine[] = [];
  const isCreditNote = meta.noteType === "CREDIT_NOTE";
  const isSalesDebitNote = meta.code === "UPWARD_PRICE_REVISION_SALES";
  const isPurchaseRateIncreaseNote = meta.code === "SUPPLIER_PRICE_ESCALATION_PURCHASE";

  if (isPurchaseRateIncreaseNote) {
    // Purchase Rate Increase: Dr Purchase Revision + Dr Input Credit GST -> Cr Supplier
    lines.push({ side: "Dr", label: "Purchase Price Escalation A/c", accountId: input.baseLedgerId, amount: taxable });
    if (igstAmount > 0) lines.push({ side: "Dr", label: `Input IGST Credit (${rate}%)`, accountId: routing?.igstLedgerId || "", amount: igstAmount });
    if (cgstAmount > 0) lines.push({ side: "Dr", label: `Input CGST Credit (${(rate / 2).toFixed(2)}%)`, accountId: routing?.cgstLedgerId || "", amount: cgstAmount });
    if (sgstAmount > 0) lines.push({ side: "Dr", label: `Input SGST Credit (${(rate / 2).toFixed(2)}%)`, accountId: routing?.sgstLedgerId || "", amount: sgstAmount });
    lines.push({ side: "Cr", label: input.partyName || "Supplier", accountId: input.partyLedgerId, amount: grossTotal });
  } else if (isCreditNote) {
    // Dr Sales Return / Variance + Dr Output Liability GST -> Cr Customer
    lines.push({ side: "Dr", label: meta.affectsInventory === "IN" ? "Sales Return A/c" : "Price Variance / Allowance A/c", accountId: input.baseLedgerId, amount: taxable });
    if (igstAmount > 0) lines.push({ side: "Dr", label: `Output IGST (${rate}%)`, accountId: routing?.igstLedgerId || "", amount: igstAmount });
    if (cgstAmount > 0) lines.push({ side: "Dr", label: `Output CGST (${(rate / 2).toFixed(2)}%)`, accountId: routing?.cgstLedgerId || "", amount: cgstAmount });
    if (sgstAmount > 0) lines.push({ side: "Dr", label: `Output SGST (${(rate / 2).toFixed(2)}%)`, accountId: routing?.sgstLedgerId || "", amount: sgstAmount });
    lines.push({ side: "Cr", label: input.partyName || "Customer", accountId: input.partyLedgerId, amount: grossTotal });
  } else if (isSalesDebitNote) {
    // Dr Customer -> Cr Sales Escalation + Cr Output Liability GST
    lines.push({ side: "Dr", label: input.partyName || "Customer", accountId: input.partyLedgerId, amount: grossTotal });
    lines.push({ side: "Cr", label: "Sales Price Revision A/c", accountId: input.baseLedgerId, amount: taxable });
    if (igstAmount > 0) lines.push({ side: "Cr", label: `Output IGST (${rate}%)`, accountId: routing?.igstLedgerId || "", amount: igstAmount });
    if (cgstAmount > 0) lines.push({ side: "Cr", label: `Output CGST (${(rate / 2).toFixed(2)}%)`, accountId: routing?.cgstLedgerId || "", amount: cgstAmount });
    if (sgstAmount > 0) lines.push({ side: "Cr", label: `Output SGST (${(rate / 2).toFixed(2)}%)`, accountId: routing?.sgstLedgerId || "", amount: sgstAmount });
  } else {
    // Purchase Debit Note: Dr Supplier -> Cr Purchase Return / Variance + Cr Input Credit GST
    lines.push({ side: "Dr", label: input.partyName || "Supplier", accountId: input.partyLedgerId, amount: grossTotal });
    lines.push({ side: "Cr", label: meta.affectsInventory === "OUT" ? "Purchase Return A/c" : "Purchase Claim / Price Diff A/c", accountId: input.baseLedgerId, amount: taxable });
    if (igstAmount > 0) lines.push({ side: "Cr", label: `Input IGST Credit Reversal (${rate}%)`, accountId: routing?.igstLedgerId || "", amount: igstAmount });
    if (cgstAmount > 0) lines.push({ side: "Cr", label: `Input CGST Credit Reversal (${(rate / 2).toFixed(2)}%)`, accountId: routing?.cgstLedgerId || "", amount: cgstAmount });
    if (sgstAmount > 0) lines.push({ side: "Cr", label: `Input SGST Credit Reversal (${(rate / 2).toFixed(2)}%)`, accountId: routing?.sgstLedgerId || "", amount: sgstAmount });
  }

  const drSum = round2(lines.filter((l) => l.side === "Dr").reduce((s, l) => s + l.amount, 0));
  const crSum = round2(lines.filter((l) => l.side === "Cr").reduce((s, l) => s + l.amount, 0));

  return {
    meta,
    taxableValue: taxable,
    cgstAmount,
    sgstAmount,
    igstAmount,
    gstTotal: round2(igstAmount + cgstAmount + sgstAmount),
    grossTotal,
    stockDirection: meta.affectsInventory,
    autoGstRouting: routing,
    lines,
    balanced: Math.abs(drSum - crSum) < 0.01,
  };
}
