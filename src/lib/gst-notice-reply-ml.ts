import type { GstNoticeFormType } from "@/lib/gst-portal-hub";

export type NoticeReplyTone = "CONCISE" | "LEGAL_DETAILED" | "WITHOUT_PREJUDICE_DRC03";

export interface NoticeReplyBooksContext {
  salesCount: number;
  purchaseCount: number;
  outputTaxTotal: number;
  itcClaimedTotal: number;
  rcmTaxTotal: number;
  ewbMissingCount: number;
  invalidGstinCount: number;
  unpaid180dCount: number;
  periodMatched: boolean;
}

export interface NoticeReplyLearnedPrecedent {
  formType: GstNoticeFormType;
  keywordSignature: string;
  sampleNote: string;
  toneUsed: NoticeReplyTone;
  outcome: "DRAFT_SAVED" | "REPLIED" | "CLOSED_FAVORABLE";
  updatedAt: string;
}

export interface NoticeReplyFormStats {
  samples: number;
  approved: number;
  favorable: number;
  preferredTone: NoticeReplyTone;
}

export interface GstNoticeReplyMlState {
  version: number;
  totalSamples: number;
  updatedAt: string;
  byForm: Partial<Record<GstNoticeFormType, NoticeReplyFormStats>>;
  /** Keyed by `${tenantId}::${id}` so tenant-specific wording never leaks cross-tenant */
  precedents: Record<string, NoticeReplyLearnedPrecedent>;
}

export interface GeneratedNoticeReplyDraft {
  replyForm: string;
  subject: string;
  legalSectionsCited: string[];
  annexureChecklist: string[];
  defenseArguments: string[];
  replyText: string;
  drc03Guidance: string | null;
  confidencePct: number;
  precedentsMatched: number;
  engineUsed: string;
  modelKey: "gst_notice_reply_ml";
  generatedAt: string;
}

export const GST_NOTICE_REPLY_MODEL_KEY = "gst_notice_reply_ml";
const MAX_PRECEDENTS = 250;

export function emptyNoticeReplyMlState(): GstNoticeReplyMlState {
  return {
    version: 1,
    totalSamples: 0,
    updatedAt: new Date().toISOString(),
    byForm: {},
    precedents: {},
  };
}

function fmtInr(n: number): string {
  return (Number.isFinite(n) ? n : 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function tokenizeSig(text: string): string[] {
  return Array.from(
    new Set(
      String(text || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !["gst", "notice", "tax", "the", "and", "for", "from", "with", "under"].includes(w))
    )
  ).slice(0, 12);
}

interface FormBlueprint {
  replyForm: string;
  statutoryRef: string;
  defaultSections: string[];
  defaultAnnexures: string[];
  defaultGrounds: string[];
}

const NOTICE_BLUEPRINTS: Record<GstNoticeFormType, FormBlueprint> = {
  "ASMT-10": {
    replyForm: "GST ASMT-11",
    statutoryRef: "Section 61 of CGST Act, 2017 read with Rule 99(2)",
    defaultSections: [
      "Sec 61(2) CGST Act — Explanation in Form ASMT-11",
      "Rule 99(2) CGST Rules — Scrutiny explanation window",
      "Sec 16(2)(aa) & Rule 36(4) — ITC eligibility matching GSTR-2B",
    ],
    defaultAnnexures: [
      "Invoice-wise GSTR-1 vs GSTR-3B reconciliation Excel/PDF",
      "GSTR-2B vs Books ITC reconciliation statement",
      "Tax payment challan / DRC-03 copy (if any admitted variance)",
      "Copy of relevant sample Tax Invoices & E-Way Bills",
    ],
    defaultGrounds: [
      "All reported outward supplies and input tax credit claims are duly reconciled with audited books of accounts and returns filed on the GST Common Portal.",
      "Any timing variance between GSTR-2B and GSTR-3B represents bonafide invoices booked under accrual/receipt rules and remains well within the statutory window under Section 16(4).",
    ],
  },
  "DRC-01": {
    replyForm: "GST DRC-06",
    statutoryRef: "Section 73 / 74 / 74A (w.e.f. FY 2024-25) CGST Act read with Rule 142(4)",
    defaultSections: [
      "Sec 74A / Sec 73 CGST Act — Determination of tax (no fraud/suppression)",
      "Rule 142(4) CGST Rules — Written reply in Form DRC-06",
      "Sec 50(3) CGST Act — Interest only on wrongly availed AND utilized ITC",
      "Sec 75(4) CGST Act — Mandatory opportunity of personal hearing",
    ],
    defaultAnnexures: [
      "Point-wise reconciliation schedule addressing each paragraph of SCN",
      "Copies of Invoices, LRs/E-Way Bills & Bank Payment Proofs (Rule 37 compliance)",
      "CA Certificate / Audited Financial Statement extract supporting turnover & ITC",
      "Copy of DRC-03 voluntary deposit (only if any undisputed amount is paid)",
    ],
    defaultGrounds: [
      "The Taxpayer has acted in good faith with full disclosure in periodic returns; there is no wilful misstatement, suppression of facts, or intent to evade tax.",
      "In terms of Section 50(3) of the CGST Act, interest is leviable solely where ITC is both wrongly availed AND utilized; mere unutilized ledger balance attracts zero interest.",
      "Without prejudice, an opportunity of personal hearing under Section 75(4) of the CGST Act is respectfully requested prior to passing any adverse order.",
    ],
  },
  "DRC-01A": {
    replyForm: "DRC-01A Part B",
    statutoryRef: "Rule 142(1A) / Rule 142(2A) CGST Rules, 2017",
    defaultSections: [
      "Rule 142(2A) CGST Rules — Pre-SCN partial/full submission in Part B",
      "Sec 73(5) / Sec 74A(8) CGST Act — Reduced/nil penalty on pre-SCN compliance",
    ],
    defaultAnnexures: [
      "Reconciliation summary explaining disputed vs undisputed amounts",
      "Supporting invoice copies & GSTR-2B screenshots",
      "DRC-03 ARN copy (if paying any undisputed portion)",
    ],
    defaultGrounds: [
      "This submission is made in Part B of DRC-01A prior to issuance of formal Show Cause Notice so that proceedings may be dropped on factual verification.",
      "No discrepancy survives after accounting for timing differences, credit notes issued under Section 34, and eligible RCM credits.",
    ],
  },
  "DRC-01B": {
    replyForm: "DRC-01B Part B",
    statutoryRef: "Rule 88C(2) CGST Rules — GSTR-1/IFF vs GSTR-3B liability difference",
    defaultSections: [
      "Rule 88C(2) CGST Rules — Intimation reply in Part B",
      "Sec 34 CGST Act — Adjustment of Credit/Debit Notes",
      "Sec 50(1) Proviso — Interest on net cash liability only",
    ],
    defaultAnnexures: [
      "Month-wise GSTR-1 vs GSTR-3B liability bridge statement",
      "Details of amendments / Credit Notes / typographical corrections reported",
      "Electronic Cash/Credit Ledger extract & DRC-03 ARN (if balance payable)",
    ],
    defaultGrounds: [
      "The automated variance flagged between GSTR-1 and GSTR-3B arises from permissible return adjustments/timing/amendments duly disclosed in subsequent return periods.",
      "Any undisputed tax differential, if actually due, has been or will be discharged via Electronic Cash/Credit Ledger / Form DRC-03 with applicable net-cash interest under proviso to Section 50(1).",
    ],
  },
  "DRC-01C": {
    replyForm: "DRC-01C Part B",
    statutoryRef: "Rule 88D(2) CGST Rules — GSTR-2B vs GSTR-3B excess ITC intimation",
    defaultSections: [
      "Rule 88D(2) CGST Rules — Reply in Part B within 7 days",
      "Sec 16(2)(aa) & Rule 36(4) CGST Rules — Valid ITC conditions",
      "CBIC Circular 183/15/2022-GST & 193/05/2023-GST (for historical FY 17-18 to 21-22)",
      "Table 4(A)(1)/(2)/(3) & Table 4(D)(1) — Import IGST, RCM & Reclaimed ITC",
    ],
    defaultAnnexures: [
      "Supplier-wise GSTR-2B vs Purchase Register ITC reconciliation sheet",
      "Table 4(D)(1) Reclaimed ITC & ICEGATE Bill of Entry IGST schedule (if applicable)",
      "Bank payment proof verifying 180-day compliance under Rule 37",
      "DRC-03 copy (only if any ineligible ITC is voluntarily reversed)",
    ],
    defaultGrounds: [
      "The apparent excess of ITC in GSTR-3B Table 4(A)(5) over GSTR-2B is explained by eligible reclaim of previously reversed ITC (Table 4(D)(1)), ICEGATE Bill of Entry IGST, RCM credits, and/or bonafide rollover credits from earlier tax periods.",
      "All underlying invoices are valid tax invoices under Rule 46, goods/services have been duly received, and consideration has been paid to suppliers within 180 days as required under second proviso to Section 16(2).",
    ],
  },
  "DRC-07": {
    replyForm: "GST APL-01",
    statutoryRef: "Section 107 CGST Act, 2017 read with Rule 108 (Appeal Memo)",
    defaultSections: [
      "Sec 107(1) & (4) CGST Act — Appeal within 3 months (+1 month condonable)",
      "Sec 107(6) CGST Act — 10% pre-deposit of disputed tax (stay of balance recovery)",
      "Rule 108 CGST Rules — Electronic filing of Form APL-01",
    ],
    defaultAnnexures: [
      "Certified copy of impugned Order-in-Original (DRC-07)",
      "Statement of Facts & Grounds of Appeal",
      "Pre-deposit payment challan / Electronic Cash or Credit Ledger debit proof (10% disputed tax)",
      "Power of Attorney / Board Resolution & CA Authorization",
    ],
    defaultGrounds: [
      "The impugned Order in Form DRC-07 has been passed without properly appreciating the documentary reconciliations and statutory provisions placed on record.",
      "Upon payment of mandatory 10% pre-deposit of disputed tax under Section 107(6), recovery proceedings for the remaining demand stand automatically stayed u/s 107(7).",
    ],
  },
  "REG-17": {
    replyForm: "GST REG-18",
    statutoryRef: "Section 29(2) CGST Act read with Rule 22(1) & Rule 22(2)",
    defaultSections: [
      "Rule 22(2) CGST Rules — Reply to cancellation SCN in Form REG-18 within 7 working days",
      "Sec 29(2) CGST Act — Conditions for cancellation of registration",
    ],
    defaultAnnexures: [
      "Latest Electricity Bill / Rent Agreement / Property Ownership proof of Principal Place of Business",
      "Geotagged photographs of business premises & display signboard (Rule 18)",
      "Proof of filing all pending GSTR-1 & GSTR-3B returns with tax payment receipts",
      "Authorised signatory KYC (PAN, Aadhaar) & Bank Statement",
    ],
    defaultGrounds: [
      "The registered taxpayer is actively carrying out genuine business operations from the declared Principal Place of Business and remains fully compliant with GST law.",
      "Any delayed returns or minor procedural gaps have been duly rectified; cancellation of registration would cause grave prejudice to ongoing legitimate business and customers.",
    ],
  },
  "ADT-01": {
    replyForm: "ADT-01 Submission",
    statutoryRef: "Section 65 CGST Act, 2017 read with Rule 101",
    defaultSections: [
      "Sec 65(3)-(5) CGST Act — Departmental audit cooperation & records production",
      "Rule 101(2) CGST Rules — 15 working days notice & document schedule",
    ],
    defaultAnnexures: [
      "Audited Financial Statements (Balance Sheet, P&L, Audit Report, Tax Audit Form 3CD)",
      "GSTR-1, GSTR-2B, GSTR-3B, GSTR-9 & GSTR-9C filed copies for audit FY",
      "Trial Balance, Sales/Purchase Registers, HSN Summary & Fixed Asset Register",
      "E-Way Bill Register, RCM working & Electronic Cash/Credit/Liability Ledgers",
    ],
    defaultGrounds: [
      "In compliance with Section 65(5), the indexed compilation of statutory books, reconciliations, and filed GST returns for the audit period is submitted herewith.",
      "Our authorized representative remains available to furnish any additional ledger extracts or clarifications during audit verification.",
    ],
  },
  "RFD-08": {
    replyForm: "GST RFD-09",
    statutoryRef: "Section 54 CGST Act read with Rule 92(3) (Refund SCN Reply)",
    defaultSections: [
      "Sec 54(1) & (3) CGST Act — Statutory refund entitlement",
      "Rule 89(4) / Rule 89(5) CGST Rules — Refund computation formula",
      "Rule 92(3) CGST Rules — Reply in Form RFD-09 within 15 days",
    ],
    defaultAnnexures: [
      "Shipping Bills / EGM / BRC / FIRC copies (for Export Refunds)",
      "Annexure-B / Statement-1 / Statement-3A supplier invoice details",
      "CA Certificate confirming non-passing of tax incidence (Unjust Enrichment u/s 54(4))",
      "Copy of RFD-01 ARN & Electronic Credit Ledger debit screenshot",
    ],
    defaultGrounds: [
      "The refund claim filed in Form RFD-01 strictly conforms to Section 54 and Rule 89(4)/89(5) formula using only eligible ITC reflected in GSTR-2B.",
      "The incidence of tax has not been passed on to any other person (or falls under statutory zero-rated exception), satisfying unjust enrichment requirements.",
    ],
  },
  SCN: {
    replyForm: "GST DRC-06",
    statutoryRef: "Section 73 / 74 / 74A CGST Act read with Rule 142(4)",
    defaultSections: [
      "Sec 74A / Sec 73 CGST Act — Reply to Show Cause Notice",
      "Sec 75(4) CGST Act — Right to personal hearing",
      "Sec 50(3) CGST Act — Interest restriction on wrongly utilized ITC",
    ],
    defaultAnnexures: [
      "Point-by-point legal & factual reply to SCN allegations",
      "Reconciliation tables & supporting tax invoices/bills of entry",
      "Proof of banking consideration & statutory filings",
    ],
    defaultGrounds: [
      "Every allegation raised in the Show Cause Notice is respectfully contested on facts and applicable law; complete documentary evidence is annexed herewith.",
      "No penalty or extended limitation is invokable as there is complete absence of fraud, collusion, or wilful suppression.",
    ],
  },
  OTHER: {
    replyForm: "Written Submission",
    statutoryRef: "CGST Act, 2017 & Applicable Rules",
    defaultSections: ["CGST Act, 2017 — Principles of natural justice & factual verification"],
    defaultAnnexures: ["Copy of Notice/Intimation received", "Supporting reconciliations & invoices", "Authorisation letter"],
    defaultGrounds: [
      "This written submission respectfully addresses each query raised in the referenced communication with reconciled books of accounts.",
    ],
  },
};

export function generateGstNoticeReplyDraft(params: {
  entityName: string;
  entityGstin: string;
  entityAddress?: string;
  notice: {
    formType: GstNoticeFormType;
    refNo: string;
    din?: string;
    period?: string;
    issueDate?: string;
    dueDate?: string;
    taxDemand: number;
    interestDemand: number;
    penaltyDemand: number;
    subject?: string;
    notes?: string;
  };
  tone?: NoticeReplyTone;
  books: NoticeReplyBooksContext;
  mlState?: GstNoticeReplyMlState;
  tenantId?: string;
}): GeneratedNoticeReplyDraft {
  const { entityName, entityGstin, entityAddress, notice, books, mlState, tenantId } = params;
  const bp = NOTICE_BLUEPRINTS[notice.formType] ?? NOTICE_BLUEPRINTS.OTHER;
  const formStats = mlState?.byForm?.[notice.formType];
  const tone: NoticeReplyTone = params.tone || formStats?.preferredTone || "LEGAL_DETAILED";
  const totalDemand = notice.taxDemand + notice.interestDemand + notice.penaltyDemand;

  // Match tenant-scoped learned precedents by formType + keyword overlap
  const noticeTokens = new Set(tokenizeSig(`${notice.subject || ""} ${notice.notes || ""}`));
  const matchedPrecedents: NoticeReplyLearnedPrecedent[] = [];
  if (mlState?.precedents) {
    for (const [key, prec] of Object.entries(mlState.precedents)) {
      if (tenantId && !key.startsWith(`${tenantId}::`)) continue;
      if (prec.formType !== notice.formType) continue;
      const pTokens = tokenizeSig(prec.keywordSignature);
      const overlap = pTokens.filter((t) => noticeTokens.has(t)).length;
      if (overlap > 0 || pTokens.length === 0) matchedPrecedents.push(prec);
    }
  }
  matchedPrecedents.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  // Build smart dynamic factual grounds from REAL posted books + notice text
  const hay = `${notice.subject || ""} ${notice.notes || ""}`.toLowerCase();
  const legalSectionsCited = [...bp.defaultSections];
  const annexureChecklist = [...bp.defaultAnnexures];
  const defenseArguments = [...bp.defaultGrounds];

  if (/180|rule\s*37|unpaid/.test(hay) || books.unpaid180dCount > 0) {
    legalSectionsCited.push("Second Proviso to Sec 16(2) read with Rule 37 — 180-day payment & reclaim right");
    defenseArguments.push(
      `Books check flagged ${books.unpaid180dCount} purchase voucher(s) potentially unpaid beyond 180 days; where consideration was subsequently paid or adjusted, proportionate ITC is fully reclaimable without limitation under Rule 37(4).`
    );
  }
  if (/eway|ewb|rule\s*138|129|detention|vehicle/.test(hay) || (notice.formType === "DRC-01" && books.ewbMissingCount > 0)) {
    legalSectionsCited.push("Rule 138(14) CGST Rules — Cases exempt from E-Way Bill (services / non-motorised / intra-limit)");
    defenseArguments.push(
      `Books check reflects ${books.ewbMissingCount} posted sale(s) > ₹50,000 without an E-Way Bill number. Verify supply nature (goods vs exempt services under Rule 138(14)) before confirming any liability; attach [LR/Challan/Delivery Proof] for goods dispatches.`
    );
  }
  if (/rcm|9\(3\)|9\(4\)|gta|legal|advocate/.test(hay) || books.rcmTaxTotal > 0) {
    legalSectionsCited.push("Sec 9(3)/9(4) CGST Act — RCM liability paid in Cash & eligible ITC in Table 4(A)(3)");
    defenseArguments.push(
      `Posted books record Reverse Charge (RCM) tax of ₹${fmtInr(books.rcmTaxTotal)} — attach cash challan/PMT-06 proof verifying RCM cash discharge.`
    );
  }
  if (/invalid\s*gstin|2b|mismatch|2a/.test(hay) || books.invalidGstinCount > 0) {
    if (!legalSectionsCited.some((s) => s.includes("Circular 183"))) {
      legalSectionsCited.push("CBIC Circular 183/15/2022-GST (bonafide GSTR-2A/2B mismatch substantiation)");
    }
    if (books.invalidGstinCount > 0) {
      defenseArguments.push(
        `Books check identified ${books.invalidGstinCount} voucher(s) with malformed GSTIN entries; attach corrected supplier tax invoices and confirm clerical rectification before finalizing reply.`
      );
    }
  }
  if (/interest|50\b/.test(hay) || notice.interestDemand > 0) {
    defenseArguments.push(
      `Regarding proposed interest of ₹${fmtInr(notice.interestDemand)}: under Sec 50(1) proviso & Sec 50(3), interest cannot be computed on gross output tax or unutilized ITC balance; attach Electronic Credit Ledger monthly minimum balance working.`
    );
  }
  for (const prec of matchedPrecedents.slice(0, 2)) {
    if (prec.sampleNote) {
      defenseArguments.push(`[Learned Precedent — ${prec.outcome}]: ${prec.sampleNote.slice(0, 280)}`);
    }
  }

  const drc03Guidance =
    tone === "WITHOUT_PREJUDICE_DRC03" || totalDemand > 0
      ? `Optional DRC-03 Note: If any portion of tax demand ₹${fmtInr(notice.taxDemand)} is undisputed after verification, deposit voluntarily via Form DRC-03 (Cause: ${notice.formType === "DRC-01B" ? "DRC_01B" : notice.formType === "DRC-01C" ? "DRC_01C" : "SCN"}) using Cash/Credit Ledger and quote the DRC-03 ARN here to mitigate penalty u/s 73(5)/74A(8).`
      : null;

  const todayStr = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const periodLabel = notice.period || "Relevant Tax Period";
  const subject = `Reply in ${bp.replyForm} to ${notice.formType} Notice Ref: ${notice.refNo}${notice.din ? ` (DIN: ${notice.din})` : ""} for Period ${periodLabel} — ${entityName} (${entityGstin || "GSTIN"})`;

  const booksLine = books.periodMatched
    ? `POSTED Books Summary (${periodLabel}): ${books.salesCount} Sales (Output Tax ₹${fmtInr(books.outputTaxTotal)}), ${books.purchaseCount} Purchases (ITC ₹${fmtInr(books.itcClaimedTotal)}), RCM Tax ₹${fmtInr(books.rcmTaxTotal)}.`
    : `POSTED Books Summary (All Posted Vouchers): ${books.salesCount} Sales (Output Tax ₹${fmtInr(books.outputTaxTotal)}), ${books.purchaseCount} Purchases (ITC ₹${fmtInr(books.itcClaimedTotal)}), RCM Tax ₹${fmtInr(books.rcmTaxTotal)}.`;

  const lines: string[] = [
    `Date: ${todayStr}`,
    `To,`,
    `The Proper Officer / Assistant Commissioner (GST),`,
    `[Insert Jurisdictional Ward / Circle / Division Office]`,
    ``,
    `Subject: ${subject}`,
    `Reference: Notice ${notice.formType} No. ${notice.refNo}${notice.din ? ` | DIN: ${notice.din}` : ""}${notice.issueDate ? ` | Dated: ${notice.issueDate}` : ""}${notice.dueDate ? ` | Reply Due: ${notice.dueDate}` : ""}`,
    `Taxpayer: ${entityName} | GSTIN: ${entityGstin || "[Insert GSTIN]"}${entityAddress ? ` | Address: ${entityAddress}` : ""}`,
    ``,
    `Respected Sir / Madam,`,
    ``,
    `With reference to the above-cited communication issued under ${bp.statutoryRef} concerning "${notice.subject || `${notice.formType} discrepancy`}" (Proposed Demand — Tax: ₹${fmtInr(notice.taxDemand)}, Interest: ₹${fmtInr(notice.interestDemand)}, Penalty: ₹${fmtInr(notice.penaltyDemand)}, Total: ₹${fmtInr(totalDemand)}), we respectfully submit our reply in ${bp.replyForm} as under:`,
    ``,
    `1. FACTUAL POSITION FROM BOOKS OF ACCOUNTS`,
    `   ${booksLine}`,
  ];

  if (tone === "CONCISE") {
    lines.push(``, `2. CONCISE REPLY & GROUNDS`);
    defenseArguments.slice(0, 3).forEach((g, i) => lines.push(`   ${i + 1}. ${g}`));
  } else {
    lines.push(``, `2. LEGAL & FACTUAL SUBMISSIONS`);
    defenseArguments.forEach((g, i) => lines.push(`   (${String.fromCharCode(97 + i)}) ${g}`));
    lines.push(``, `3. STATUTORY PROVISIONS RELIED UPON`);
    legalSectionsCited.forEach((s) => lines.push(`   • ${s}`));
  }

  if (drc03Guidance && tone === "WITHOUT_PREJUDICE_DRC03") {
    lines.push(``, `4. WITHOUT PREJUDICE PAYMENT / DRC-03`, `   ${drc03Guidance}`);
  }

  lines.push(
    ``,
    `${tone === "WITHOUT_PREJUDICE_DRC03" ? "5" : tone === "CONCISE" ? "3" : "4"}. ENCLOSURES / ANNEXURES`,
    ...annexureChecklist.map((a, i) => `   Annexure-${i + 1}: ${a}`),
    ``,
    `PRAYER: In light of the above reconciled figures and statutory provisions, it is humbly prayed that the proceedings initiated vide ${notice.formType} Ref. ${notice.refNo} be dropped${notice.formType === "DRC-07" ? " / impugned order set aside" : ""}. Should any further clarification be required, kindly grant an opportunity of personal hearing before passing any adverse order.`,
    ``,
    `Thanking you,`,
    `For ${entityName}`,
    `[Authorized Signatory Name & Designation]`,
    `GSTIN: ${entityGstin || "[Insert GSTIN]"} | Contact: [Phone / Email]`,
    ``,
    `---`,
    `[CA Review Notice: Verify all [Insert ...] placeholders & attach actual PDFs before portal filing. Never file without authorized CA/management review.]`
  );

  const confidencePct = Math.min(
    96,
    Math.max(
      68,
      74 +
        (books.salesCount + books.purchaseCount > 0 ? 8 : 0) +
        Math.min(10, matchedPrecedents.length * 4) +
        Math.min(4, formStats?.approved ?? 0)
    )
  );

  return {
    replyForm: bp.replyForm,
    subject,
    legalSectionsCited,
    annexureChecklist,
    defenseArguments,
    replyText: lines.join("\n"),
    drc03Guidance,
    confidencePct,
    precedentsMatched: matchedPrecedents.length,
    engineUsed: "LOCAL_ML_RULE_ENGINE",
    modelKey: GST_NOTICE_REPLY_MODEL_KEY,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Pure state updater for `gst_notice_reply_ml` so user feedback continuously improves future drafts.
 */
export function applyNoticeReplyFeedback(
  current: GstNoticeReplyMlState,
  input: {
    tenantId: string;
    formType: GstNoticeFormType;
    subject: string;
    learnedSnippet: string;
    toneUsed: NoticeReplyTone;
    outcome: "DRAFT_SAVED" | "REPLIED" | "CLOSED_FAVORABLE";
  }
): GstNoticeReplyMlState {
  const next: GstNoticeReplyMlState = {
    version: (current.version || 1) + 1,
    totalSamples: (current.totalSamples || 0) + 1,
    updatedAt: new Date().toISOString(),
    byForm: { ...(current.byForm || {}) },
    precedents: { ...(current.precedents || {}) },
  };
  const prevForm = next.byForm[input.formType] ?? {
    samples: 0,
    approved: 0,
    favorable: 0,
    preferredTone: input.toneUsed,
  };
  next.byForm[input.formType] = {
    samples: prevForm.samples + 1,
    approved: prevForm.approved + (input.outcome !== "DRAFT_SAVED" ? 1 : 0),
    favorable: prevForm.favorable + (input.outcome === "CLOSED_FAVORABLE" ? 1 : 0),
    preferredTone: input.toneUsed,
  };

  const snippet = String(input.learnedSnippet || "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, " ")
    .trim()
    .slice(0, 320);
  if (snippet.length >= 12) {
    const sig = tokenizeSig(input.subject).join(" ");
    const pKey = `${input.tenantId}::${input.formType}::${sig.slice(0, 48) || "general"}`;
    next.precedents[pKey] = {
      formType: input.formType,
      keywordSignature: sig,
      sampleNote: snippet,
      toneUsed: input.toneUsed,
      outcome: input.outcome,
      updatedAt: next.updatedAt,
    };
    const keys = Object.keys(next.precedents);
    if (keys.length > MAX_PRECEDENTS) {
      keys
        .sort((a, b) => next.precedents[a].updatedAt.localeCompare(next.precedents[b].updatedAt))
        .slice(0, keys.length - MAX_PRECEDENTS)
        .forEach((k) => delete next.precedents[k]);
    }
  }
  return next;
}

export function buildNoticeReplyLlmPrompt(draft: GeneratedNoticeReplyDraft): string {
  return [
    `Polish this Indian GST formal reply draft (${draft.replyForm}) so it reads crisply, respectfully, and legally authoritative like a Senior Chartered Accountant.`,
    `STRICT RULES:`,
    `- Keep ALL rupee figures, Ref Nos, DINs, GSTINs, periods, form numbers, and [Insert ...] placeholders 100% UNCHANGED.`,
    `- Do NOT invent any fake invoice numbers, ARNs, dates, court case citations, or facts not present below.`,
    `- Output ONLY the polished formal reply letter (no intro chatter).`,
    ``,
    draft.replyText,
  ].join("\n");
}
