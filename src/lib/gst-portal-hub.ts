import { verifyGstinChecksum } from "./gstin-utils";

export type GstNoticeFormType =
  | "ASMT-10"
  | "DRC-01"
  | "DRC-01A"
  | "DRC-01B"
  | "DRC-01C"
  | "DRC-07"
  | "REG-17"
  | "ADT-01"
  | "RFD-08"
  | "SCN"
  | "OTHER";

export type GstNoticeStatus = "OPEN" | "IN_REVIEW" | "REPLIED" | "PAID_DRC03" | "CLOSED";

export interface GstNoticeRecord {
  id: string;
  refNo: string;
  din?: string;
  formType: GstNoticeFormType;
  section?: string;
  period: string;
  issueDate: string;
  dueDate: string;
  taxDemand: number;
  interestDemand: number;
  penaltyDemand: number;
  status: GstNoticeStatus;
  replyForm?: string;
  replyArn?: string;
  replyDraft?: string;
  replyUpdatedAt?: string;
  subject: string;
  notes?: string;
  source: "PORTAL_API" | "MANUAL" | "BOOKS_AUTO_RISK";
  updatedAt: string;
}

export interface GstTaxHeadMatrix {
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
}

export interface GstMinorHeadMatrix {
  tax: number;
  interest: number;
  penalty: number;
  fee: number;
  other: number;
}

export interface GstChallanRecord {
  id: string;
  cpin?: string;
  cin?: string;
  challanType: "PMT-06";
  reason: "ANY_OTHER" | "QRMP_MONTHLY" | "DEMAND" | "DRC_03";
  paymentMode: "EPAYMENT" | "NEFT_RTGS" | "OTC";
  retPeriod: string;
  igst: GstMinorHeadMatrix;
  cgst: GstMinorHeadMatrix;
  sgst: GstMinorHeadMatrix;
  cess: GstMinorHeadMatrix;
  totalAmount: number;
  status: "DRAFT" | "CPIN_GENERATED" | "PAID" | "EXPIRED";
  createdAt: string;
  expiryDate?: string;
  notes?: string;
}

export interface GstPmt09TransferRecord {
  id: string;
  arn?: string;
  fromMajor: "IGST" | "CGST" | "SGST" | "CESS";
  fromMinor: "tax" | "interest" | "penalty" | "fee" | "other";
  toMajor: "IGST" | "CGST" | "SGST" | "CESS";
  toMinor: "tax" | "interest" | "penalty" | "fee" | "other";
  amount: number;
  reason?: string;
  status: "DRAFT" | "SUBMITTED" | "FILED";
  createdAt: string;
}

export interface GstDrc03Record {
  id: string;
  arn?: string;
  cause: "VOLUNTARY" | "SCN" | "AUDIT" | "INVESTIGATION" | "SEC_73" | "SEC_74" | "SEC_74A" | "ANNUAL_RETURN" | "DRC_01B" | "DRC_01C";
  linkedNoticeRef?: string;
  periodFrom: string;
  periodTo: string;
  payMode: "CASH_LEDGER" | "CREDIT_LEDGER" | "MIXED";
  taxAmount: GstTaxHeadMatrix;
  interestAmount: GstTaxHeadMatrix;
  penaltyAmount: GstTaxHeadMatrix;
  totalAmount: number;
  status: "DRAFT" | "SUBMITTED" | "FILED";
  createdAt: string;
  remarks?: string;
}

export type GstRefundCategory =
  | "EXPWOP"
  | "EXPWP"
  | "IDS"
  | "EXCESS_CASH"
  | "DEEMED_EXPORT"
  | "SEZ_WOP"
  | "SEZ_WP"
  | "ASSESSMENT_ORDER"
  | "OTHER";

export type GstRefundStatus =
  | "DRAFT"
  | "ARN_GENERATED"
  | "RFD-02_ACK"
  | "RFD-03_DEFICIENCY"
  | "RFD-04_PROVISIONAL"
  | "RFD-06_SANCTIONED"
  | "RFD-05_CREDITED"
  | "REJECTED";

export interface GstRefundClaimRecord {
  id: string;
  arn?: string;
  category: GstRefundCategory;
  periodFrom: string;
  periodTo: string;
  claimedIgst: number;
  claimedCgst: number;
  claimedSgst: number;
  claimedCess: number;
  totalClaimed: number;
  bankAccountNo?: string;
  bankIfsc?: string;
  undertakingAccepted: boolean;
  status: GstRefundStatus;
  lastCheckedAt?: string;
  portalStatusNote?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GstReversalStatementEntry {
  id: string;
  period: string;
  entryType: "REVERSAL_TABLE_4B2" | "RULE_37_180D" | "RULE_42_43" | "RECLAIM_TABLE_4D1";
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  total: number;
  reason: string;
  createdAt: string;
}

export type GstElectronicLedgerType = "CREDIT" | "CASH" | "LIABILITY" | "REVERSAL" | "RCM";

export interface GstImportedLedgerEntry {
  id: string;
  ledgerType: GstElectronicLedgerType;
  period: string; // MMYYYY
  date: string;
  refNo: string;
  description: string;
  drCr: "DR" | "CR" | "BAL";
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  total: number;
  closingTotal?: number;
  sourceFile?: string;
  importedAt: string;
}

export interface GstMonthlyPortalSnapshot {
  period: string; // MMYYYY
  credit: GstTaxHeadMatrix;
  cash: GstTaxHeadMatrix;
  liability: GstTaxHeadMatrix;
  reversal?: GstTaxHeadMatrix;
  rcm?: GstTaxHeadMatrix;
  entriesCount?: number;
  portalSource: "MANUAL" | "GSTR1_2B_JSON" | "GSP_API" | "PORTAL_LEDGER_FILE";
  notes?: string;
  savedAt: string;
}

export interface GstPortalHubStore {
  notices: GstNoticeRecord[];
  challans: GstChallanRecord[];
  pmt09Transfers: GstPmt09TransferRecord[];
  drc03Payments: GstDrc03Record[];
  refunds: GstRefundClaimRecord[];
  reversals: GstReversalStatementEntry[];
  ledgerSnapshots?: GstMonthlyPortalSnapshot[];
  ledgerEntries?: GstImportedLedgerEntry[];
  lastGspSyncAt?: string;
  customGspNoticeEndpoint?: string;
}

export function emptyPortalHubStore(): GstPortalHubStore {
  return {
    notices: [],
    challans: [],
    pmt09Transfers: [],
    drc03Payments: [],
    refunds: [],
    reversals: [],
    ledgerSnapshots: [],
    ledgerEntries: [],
  };
}

export function sumMinorHead(h: GstMinorHeadMatrix): number {
  const n = (v: number) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
  return round2(n(h.tax) + n(h.interest) + n(h.penalty) + n(h.fee) + n(h.other));
}

export function round2(n: number): number {
  return Number.isFinite(Number(n)) ? Math.round(Number(n) * 100) / 100 : 0;
}

export interface VoucherLikeForGstHub {
  id: string;
  voucher_type: string;
  status: string;
  posting_date: string;
  taxable_amount?: string | number | null;
  gst_amount?: string | number | null;
  igst_amount?: string | number | null;
  cgst_amount?: string | number | null;
  sgst_amount?: string | number | null;
  cess_amount?: string | number | null;
  total_amount?: string | number | null;
  is_rcm?: boolean | null;
  is_import?: boolean | null;
  is_eligible_for_itc?: boolean | null;
  gst_registration_type?: string | null;
  country_of_residence?: string | null;
  note_direction?: "OUTWARD" | "INWARD" | "OTHER" | null;
}

export interface SixGstLedgersSummary {
  outputLedger: {
    igst: number;
    cgst: number;
    sgst: number;
    cess: number;
    total: number;
  };
  creditLedger: {
    igst: number;
    cgst: number;
    sgst: number;
    cess: number;
    total: number;
  };
  cashLedgerEstimate: {
    igst: number;
    cgst: number;
    sgst: number;
    cess: number;
    netCashPayable: number;
    rcmCashLiability: number;
    totalCashRequired: number;
  };
  liabilityRegister: {
    part1ReturnOutput: number;
    part2OpenNoticesDemand: number;
    totalLiability: number;
  };
  reversalAndReclaim: {
    totalReversed: number;
    totalReclaimed: number;
    netReclaimableBalance: number;
  };
  rcmStatement: {
    rcmLiabilityTotal: number;
    rcmEligibleItcTotal: number;
    rcmIgst: number;
    rcmCgst: number;
    rcmSgst: number;
  };
  negativeLiabilityStatement: {
    creditNoteExcess: number;
    salesOutput: number;
    carryForwardNegative: number;
  };
}

function splitVoucherTax(v: VoucherLikeForGstHub): GstTaxHeadMatrix {
  const igst = Math.max(0, Number(v.igst_amount || 0) || 0);
  const cgst = Math.max(0, Number(v.cgst_amount || 0) || 0);
  const sgst = Math.max(0, Number(v.sgst_amount || 0) || 0);
  const cess = Math.max(0, Number(v.cess_amount || 0) || 0);
  if (igst > 0 || cgst > 0 || sgst > 0 || cess > 0) {
    return { igst: round2(igst), cgst: round2(cgst), sgst: round2(sgst), cess: round2(cess) };
  }
  const tot = Math.max(0, Number(v.gst_amount || 0) || 0);
  if (v.is_import) return { igst: round2(tot), cgst: 0, sgst: 0, cess: 0 };
  const half = round2(tot / 2);
  return { igst: 0, cgst: half, sgst: round2(tot - half), cess: 0 };
}

/**
 * Computes all 6 GST electronic ledger estimates strictly from POSTED vouchers + persisted hub store.
 */
export function computeBooksSixGstLedgers(
  vouchers: VoucherLikeForGstHub[],
  store: GstPortalHubStore
): SixGstLedgersSummary {
  const posted = vouchers.filter((v) => !v.status || v.status === "POSTED");
  let crI = 0, crC = 0, crS = 0, crCs = 0;
  let outI = 0, outC = 0, outS = 0, outCess = 0;
  let cnI = 0, cnC = 0, cnS = 0, cnCess = 0;
  let rcmI = 0, rcmC = 0, rcmS = 0, rcmItc = 0;

  for (const v of posted) {
    const t = splitVoucherTax(v);
    if (v.voucher_type === "SALES") {
      outI += t.igst;
      outC += t.cgst;
      outS += t.sgst;
      outCess += t.cess;
    } else if (v.voucher_type === "CREDIT_NOTE") {
      if ((v as { gst_return_section?: string }).gst_return_section !== "EXCLUDED") {
        cnI += t.igst;
        cnC += t.cgst;
        cnS += t.sgst;
        cnCess += t.cess;
      }
    } else if (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") {
      if (v.is_eligible_for_itc !== false) {
        crI += t.igst;
        crC += t.cgst;
        crS += t.sgst;
        crCs += t.cess;
      }
      if (v.is_rcm) {
        rcmI += t.igst;
        rcmC += t.cgst;
        rcmS += t.sgst;
        if (v.is_eligible_for_itc !== false) rcmItc += t.igst + t.cgst + t.sgst;
      }
    } else if (v.voucher_type === "DEBIT_NOTE") {
      if ((v as { gst_return_section?: string }).gst_return_section !== "EXCLUDED") {
        if (v.note_direction === "OUTWARD") {
          outI += t.igst;
          outC += t.cgst;
          outS += t.sgst;
          outCess += t.cess;
        } else if (v.note_direction !== "OTHER" && v.is_eligible_for_itc !== false) {
          crI -= t.igst;
          crC -= t.cgst;
          crS -= t.sgst;
          crCs -= t.cess;
        }
      }
    }
  }

  // Exact Sec 49(5) + Rule 88A + CBIC Circular 98/17/2019-GST utilization:
  // - IGST ITC must first offset IGST output; remaining IGST ITC offsets CGST/SGST shortfalls in any proportion.
  // - CGST ITC offsets CGST output then remaining IGST output (NEVER SGST output).
  // - SGST ITC offsets SGST output then remaining IGST output (NEVER CGST output).
  // - Compensation Cess ITC is strictly ring-fenced to Cess output (Sec 11 Cess Act).
  const outTotal = outI + outC + outS + outCess;
  const cnTotal = cnI + cnC + cnS + cnCess;
  const netOutI = Math.max(0, outI - cnI);
  const netOutC = Math.max(0, outC - cnC);
  const netOutS = Math.max(0, outS - cnS);
  const netOutCess = Math.max(0, outCess - cnCess);

  let remOutI = netOutI;
  let remOutC = netOutC;
  let remOutS = netOutS;
  let remCrI = Math.max(0, crI);
  let remCrC = Math.max(0, crC);
  let remCrS = Math.max(0, crS);

  // Step 1: Exhaust IGST ITC completely first (IGST -> IGST, then CGST, then SGST) per Rule 88A & Circular 98/17/2019-GST
  const igstOnIgst = Math.min(remCrI, remOutI);
  remCrI -= igstOnIgst;
  remOutI -= igstOnIgst;
  const igstOnCgst = Math.min(remCrI, remOutC);
  remCrI -= igstOnCgst;
  remOutC -= igstOnCgst;
  const igstOnSgst = Math.min(remCrI, remOutS);
  remCrI -= igstOnSgst;
  remOutS -= igstOnSgst;
  // Step 2: CGST ITC -> remaining CGST output, then remaining IGST output (NEVER SGST!)
  const cgstOnCgst = Math.min(remCrC, remOutC);
  remCrC -= cgstOnCgst;
  remOutC -= cgstOnCgst;
  const cgstOnIgst = Math.min(remCrC, remOutI);
  remCrC -= cgstOnIgst;
  remOutI -= cgstOnIgst;
  // Step 3: SGST ITC -> remaining SGST output, then remaining IGST output (NEVER CGST!)
  const sgstOnSgst = Math.min(remCrS, remOutS);
  remCrS -= sgstOnSgst;
  remOutS -= sgstOnSgst;
  const sgstOnIgst = Math.min(remCrS, remOutI);
  remCrS -= sgstOnIgst;
  remOutI -= sgstOnIgst;

  const nonCessCr = round2(Math.max(0, crI) + Math.max(0, crC) + Math.max(0, crS));
  const cessCr = round2(Math.max(0, crCs));
  const crTotal = round2(nonCessCr + cessCr);
  const netOut = round2(netOutI + netOutC + netOutS + netOutCess);
  const rcmTotal = round2(rcmI + rcmC + rcmS);
  const netCash = round2(remOutI + remOutC + remOutS + Math.max(0, netOutCess - cessCr));
  const openDemand = round2(
    store.notices
      .filter((n) => n.status !== "CLOSED" && n.status !== "PAID_DRC03")
      .reduce((s, n) => s + Math.max(0, n.taxDemand + n.interestDemand + n.penaltyDemand), 0)
  );
  const totalReversed = round2(
    store.reversals
      .filter((r) => r.entryType !== "RECLAIM_TABLE_4D1")
      .reduce((s, r) => s + Math.max(0, r.total), 0)
  );
  const totalReclaimed = round2(
    store.reversals
      .filter((r) => r.entryType === "RECLAIM_TABLE_4D1")
      .reduce((s, r) => s + Math.max(0, r.total), 0)
  );

  return {
    outputLedger: {
      igst: round2(netOutI),
      cgst: round2(netOutC),
      sgst: round2(netOutS),
      cess: round2(netOutCess),
      total: netOut,
    },
    creditLedger: {
      igst: round2(Math.max(0, crI)),
      cgst: round2(Math.max(0, crC)),
      sgst: round2(Math.max(0, crS)),
      cess: round2(Math.max(0, crCs)),
      total: crTotal,
    },
    cashLedgerEstimate: {
      igst: round2(remOutI + rcmI),
      cgst: round2(remOutC + rcmC),
      sgst: round2(remOutS + rcmS),
      cess: round2(Math.max(0, netOutCess - cessCr)),
      netCashPayable: netCash,
      rcmCashLiability: rcmTotal,
      totalCashRequired: round2(netCash + rcmTotal),
    },
    liabilityRegister: {
      part1ReturnOutput: netOut,
      part2OpenNoticesDemand: openDemand,
      totalLiability: round2(netOut + openDemand + rcmTotal),
    },
    reversalAndReclaim: {
      totalReversed,
      totalReclaimed,
      netReclaimableBalance: round2(Math.max(0, totalReversed - totalReclaimed)),
    },
    rcmStatement: {
      rcmLiabilityTotal: rcmTotal,
      rcmEligibleItcTotal: round2(rcmItc),
      rcmIgst: round2(rcmI),
      rcmCgst: round2(rcmC),
      rcmSgst: round2(rcmS),
    },
    negativeLiabilityStatement: {
      creditNoteExcess: round2(Math.max(0, cnTotal - outTotal)),
      salesOutput: round2(outTotal),
      carryForwardNegative: round2(Math.max(0, cnTotal - outTotal)),
    },
  };
}

/**
 * Computes exact GST Refund Eligibility under:
 * - Rule 89(4): Exports without payment (LUT — EXPWOP)
 * - Rule 89(5) Notif. 14/2022-CT: Inverted Duty Structure (proportionate Net ITC ratio)
 */
export function computeGstRefundEligibility(params: {
  exportZeroRatedTurnover: number;
  invertedRatedTurnover: number;
  adjustedTotalTurnover: number;
  outputTaxOnInverted: number;
  netItcInputsGoods: number;
  netItcInputServices: number;
  excessCashLedgerBalance?: number;
}) {
  const safe = (v: number) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
  const expT = safe(params.exportZeroRatedTurnover);
  const invT = safe(params.invertedRatedTurnover);
  const adjT = Math.max(safe(params.adjustedTotalTurnover), expT + invT);
  const outInv = safe(params.outputTaxOnInverted);
  const itcGoods = safe(params.netItcInputsGoods);
  const itcServices = safe(params.netItcInputServices);
  const totalItc = itcGoods + itcServices;

  const rule89_4ExpWopRefund = adjT > 0 ? round2((expT * totalItc) / adjT) : 0;
  // Notif. 14/2022-CT: subtract OutputTax * (Net ITC Inputs / (Net ITC Inputs + Input Services ITC))
  const goodsShareRatio = totalItc > 0 ? itcGoods / totalItc : 1;
  const rule89_5Raw = adjT > 0 ? (invT * itcGoods) / adjT - outInv * goodsShareRatio : 0;
  const rule89_5InvertedRefund = round2(Math.max(0, rule89_5Raw));
  const excessCashRefund = round2(safe(params.excessCashLedgerBalance ?? 0));

  return {
    rule89_4ExpWopRefund,
    rule89_5InvertedRefund,
    goodsShareRatioPct: round2(goodsShareRatio * 100),
    excessCashRefund,
    totalIndicativeMax: round2(rule89_4ExpWopRefund + rule89_5InvertedRefund + excessCashRefund),
  };
}

export function buildPmt06ChallanJson(gstin: string, c: GstChallanRecord) {
  return {
    form: "GST PMT-06",
    gstin,
    reason: c.reason,
    paymentMode: c.paymentMode,
    retPeriod: c.retPeriod,
    cpin: c.cpin || null,
    cin: c.cin || null,
    taxDetails: {
      igst: c.igst,
      cgst: c.cgst,
      sgst: c.sgst,
      cess: c.cess,
      total: c.totalAmount,
    },
    generatedAt: c.createdAt,
  };
}

export function buildPmt09TransferJson(gstin: string, t: GstPmt09TransferRecord) {
  return {
    form: "GST PMT-09",
    gstin,
    arn: t.arn || null,
    transferFrom: { majorHead: t.fromMajor, minorHead: t.fromMinor },
    transferTo: { majorHead: t.toMajor, minorHead: t.toMinor },
    amount: t.amount,
    reason: t.reason || "Intra/Inter-head Cash Ledger reallocation",
    createdAt: t.createdAt,
  };
}

export function buildDrc03PayloadJson(gstin: string, d: GstDrc03Record) {
  return {
    form: "GST DRC-03",
    gstin,
    causeOfPayment: d.cause,
    linkedNoticeRef: d.linkedNoticeRef || null,
    taxPeriod: { from: d.periodFrom, to: d.periodTo },
    paymentMode: d.payMode,
    breakup: {
      tax: d.taxAmount,
      interest: d.interestAmount,
      penalty: d.penaltyAmount,
      total: d.totalAmount,
    },
    remarks: d.remarks || "",
    createdAt: d.createdAt,
  };
}

export function buildRfd01RefundJson(gstin: string, r: GstRefundClaimRecord) {
  return {
    form: "GST RFD-01",
    gstin,
    arn: r.arn || null,
    refundCategory: r.category,
    taxPeriod: { from: r.periodFrom, to: r.periodTo },
    claimedAmounts: {
      igst: r.claimedIgst,
      cgst: r.claimedCgst,
      sgst: r.claimedSgst,
      cess: r.claimedCess,
      total: r.totalClaimed,
    },
    bankDetails: {
      accountNo: r.bankAccountNo || "",
      ifsc: r.bankIfsc || "",
    },
    declarationAccepted: r.undertakingAccepted,
    status: r.status,
    generatedAt: r.createdAt,
  };
}

export interface GstApiCapabilityRow {
  module: string;
  operation: string;
  providerStatus: "LIVE_GSTINAPI" | "DIRECT_GSP_BRIDGE" | "JSON_AND_PORTAL_SYNC";
  gspAction: string;
  endpointNote: string;
}

export const GST_API_CAPABILITY_MATRIX: GstApiCapabilityRow[] = [
  { module: "Auth & Session", operation: "6h Portal OTP Request / Verify / Connections / Disconnect", providerStatus: "LIVE_GSTINAPI", gspAction: "gst_connect_request_otp", endpointNote: "POST /v1/gst/filing/connections" },
  { module: "Electronic Ledgers", operation: "Cash & Credit Ledger Balances (IGST/CGST/SGST/CESS)", providerStatus: "LIVE_GSTINAPI", gspAction: "gstr3b_ledgers", endpointNote: "POST /v1/gstr3b/ledgers" },
  { module: "Electronic Ledgers", operation: "Liability Register (PMT-01) Detailed Statement", providerStatus: "DIRECT_GSP_BRIDGE", gspAction: "gst_liability_ledger_fetch", endpointNote: "Requires Direct GSTN GSP (or Portal JSON import)" },
  { module: "Electronic Ledgers", operation: "Credit Reversal & Reclaim Statement (Table 4B2/4D1)", providerStatus: "DIRECT_GSP_BRIDGE", gspAction: "gst_reversal_ledger_fetch", endpointNote: "Requires Direct GSTN GSP + Local Rule 37/42/43 Tracker" },
  { module: "Electronic Ledgers", operation: "RCM Liability & ITC Statement (Sec 9(3)/9(4))", providerStatus: "DIRECT_GSP_BRIDGE", gspAction: "gst_rcm_ledger_fetch", endpointNote: "Requires Direct GSTN GSP + Books RCM Ledger" },
  { module: "Notices & Orders", operation: "Fetch ASMT-10 / DRC-01 / DRC-01B / DRC-01C / DRC-07 / SCN", providerStatus: "DIRECT_GSP_BRIDGE", gspAction: "gst_notices_fetch", endpointNote: "Direct GSTN GSP or Register + JSON Draft Export" },
  { module: "Payments & Challans", operation: "Create PMT-06 Challan / Check CPIN-CIN Status", providerStatus: "DIRECT_GSP_BRIDGE", gspAction: "gst_challan_create", endpointNote: "Direct GSTN GSP + Official PMT-06 JSON Builder" },
  { module: "Payments & Challans", operation: "PMT-09 Cash Ledger Transfer & DRC-03 Voluntary Payment", providerStatus: "DIRECT_GSP_BRIDGE", gspAction: "gst_pmt09_transfer", endpointNote: "Direct GSTN GSP + Official JSON Draft" },
  { module: "Refunds", operation: "Apply RFD-01 Refund & Track 15-Char ARN Status", providerStatus: "DIRECT_GSP_BRIDGE", gspAction: "gst_refund_apply", endpointNote: "Rule 89(4)/89(5) Auto-Calc + RFD-01 JSON + GSP Submit" },
  { module: "Returns & IMS", operation: "GSTR-1 / 1A / 2A / 2B / 3B Fetch, Save, Offset, EVC File & IMS", providerStatus: "LIVE_GSTINAPI", gspAction: "gstr1_fetch", endpointNote: "Full gstinapi.in v1.2.0 lifecycle" },
  { module: "E-Invoice & E-Way", operation: "IRN Generate/Cancel/Details + EWB Generate/Extend/PDF/Close", providerStatus: "LIVE_GSTINAPI", gspAction: "ewaybill_generate", endpointNote: "Live NIC IRP/EWB with encrypted entity vault" },
  { module: "Master & Recon", operation: "GSTIN Profile, PAN→GSTINs, Udyam, MCA CIN, HSN, Watchlists, Webhooks", providerStatus: "LIVE_GSTINAPI", gspAction: "gstin_complete_profile", endpointNote: "Live gstinapi.in v1.2.0 tools" },
];

export interface ParsedPortalLedgerBalances {
  credit: GstTaxHeadMatrix & { total: number };
  cash: GstTaxHeadMatrix & { total: number };
  liabilityTotal: number;
  sourceLabel: string;
}

function readHeadAmount(obj: unknown): number {
  if (typeof obj === "number") return Number.isFinite(obj) ? round2(obj) : 0;
  if (typeof obj === "string") {
    const n = Number(obj.replace(/,/g, ""));
    return Number.isFinite(n) ? round2(n) : 0;
  }
  if (obj && typeof obj === "object") {
    const r = obj as Record<string, unknown>;
    const hasParts =
      r.tx !== undefined ||
      r.tax !== undefined ||
      r.intr !== undefined ||
      r.interest !== undefined ||
      r.pen !== undefined ||
      r.penalty !== undefined ||
      r.fee !== undefined ||
      r.oth !== undefined ||
      r.other !== undefined;
    if (hasParts) {
      return round2(
        readHeadAmount(r.tx ?? r.tax ?? 0) +
          readHeadAmount(r.intr ?? r.interest ?? 0) +
          readHeadAmount(r.pen ?? r.penalty ?? 0) +
          readHeadAmount(r.fee ?? 0) +
          readHeadAmount(r.oth ?? r.other ?? 0)
      );
    }
    return readHeadAmount(r.tot ?? r.total ?? 0);
  }
  return 0;
}

function parseTaxHeads(node: unknown): GstTaxHeadMatrix & { total: number } {
  const o = (node && typeof node === "object" ? node : {}) as Record<string, unknown>;
  const igst = readHeadAmount(o.igst ?? o.igst_bal ?? o.iamt ?? o.igstBal);
  const cgst = readHeadAmount(o.cgst ?? o.cgst_bal ?? o.camt ?? o.cgstBal);
  const sgst = readHeadAmount(o.sgst ?? o.sgst_bal ?? o.samt ?? o.sgstBal);
  const cess = readHeadAmount(o.cess ?? o.cess_bal ?? o.csamt ?? o.cessBal);
  return { igst, cgst, sgst, cess, total: round2(igst + cgst + sgst + cess) };
}

/**
 * Extracts real Electronic Credit, Cash & Liability balances from either:
 * - gstinapi.in POST /v1/gstr3b/ledgers JSON response
 * - Official GST Portal downloaded JSON exports
 */
export function parsePortalLedgerBalances(rawInput: unknown): ParsedPortalLedgerBalances | null {
  let obj: Record<string, unknown> | null = null;
  if (typeof rawInput === "string") {
    try {
      const p = JSON.parse(rawInput);
      if (p && typeof p === "object") obj = p as Record<string, unknown>;
    } catch {
      return null;
    }
  } else if (rawInput && typeof rawInput === "object") {
    obj = rawInput as Record<string, unknown>;
  }
  if (!obj) return null;

  const gspResp = (obj.gspResponse && typeof obj.gspResponse === "object" ? obj.gspResponse : obj) as Record<string, unknown>;
  const cashCredRoot = (gspResp.cashAndCreditLedgers && typeof gspResp.cashAndCreditLedgers === "object"
    ? gspResp.cashAndCreditLedgers
    : gspResp) as Record<string, unknown>;
  const data = (cashCredRoot.data && typeof cashCredRoot.data === "object"
    ? cashCredRoot.data
    : cashCredRoot.result && typeof cashCredRoot.result === "object"
      ? cashCredRoot.result
      : cashCredRoot) as Record<string, unknown>;

  const creditNode = data.itc_bal ?? data.credit_ledger ?? data.cl_bal ?? data.creditBalance ?? data.itcBal ?? null;
  const cashNode = data.cash_bal ?? data.cash_ledger ?? data.cashBalance ?? data.cashBal ?? null;
  const liabNode = data.liab_bal ?? data.liability_ledger ?? data.liabilityBalance ?? data.totalLiability ?? null;

  const credit = parseTaxHeads(creditNode);
  const cash = parseTaxHeads(cashNode);
  const liabilityTotal =
    typeof liabNode === "number" || typeof liabNode === "string"
      ? readHeadAmount(liabNode)
      : liabNode && typeof liabNode === "object"
        ? parseTaxHeads(liabNode).total
        : 0;

  if (credit.total === 0 && cash.total === 0 && liabilityTotal === 0) return null;
  return {
    credit,
    cash,
    liabilityTotal,
    sourceLabel: cashNode || creditNode ? "GST Portal / GSP Ledger JSON" : "Custom JSON",
  };
}

export interface NoticeRiskTrigger {
  id: string;
  likelyNoticeForm: GstNoticeFormType;
  severity: "HIGH" | "MEDIUM";
  voucherNumber: string;
  period: string;
  riskAmount: number;
  summary: string;
}

/**
 * Scans POSTED vouchers to proactively flag real books risks that commonly trigger
 * ASMT-10 / DRC-01B / DRC-01C / Rule 37 / Rule 138 GST notices.
 */
export function scanBooksForNoticeRisks(
  vouchers: Array<VoucherLikeForGstHub & { voucher_number?: string; party_gstin?: string | null; eway_bill_no?: string | null; payment_status?: string | null }>,
  asOfIso = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
): NoticeRiskTrigger[] {
  const asOfMs = Date.parse(`${asOfIso.slice(0, 10)}T00:00:00Z`) || Date.now();
  const triggers: NoticeRiskTrigger[] = [];

  for (const v of vouchers) {
    if (v.status && v.status !== "POSTED") continue;
    const gstAmt = round2(Number(v.gst_amount || 0) || Number(v.igst_amount || 0) + Number(v.cgst_amount || 0) + Number(v.sgst_amount || 0));
    const totAmt = round2(Number(v.total_amount || 0));
    const pGstin = String(v.party_gstin || "").trim().toUpperCase();
    const mm = String(v.posting_date || "").slice(5, 7);
    const yyyy = String(v.posting_date || "").slice(0, 4);
    const period = mm && yyyy ? `${mm}${yyyy}` : "";
    const vNo = v.voucher_number || v.id.slice(0, 8);

    // 1. Invalid GSTIN format/checksum on B2B taxable invoice -> ASMT-10 / DRC-01C ITC risk
    if (pGstin && !verifyGstinChecksum(pGstin) && gstAmt > 0) {
      triggers.push({
        id: `risk-gstin-${v.id}`,
        likelyNoticeForm: v.voucher_type === "PURCHASE" ? "DRC-01C" : "ASMT-10",
        severity: "HIGH",
        voucherNumber: vNo,
        period,
        riskAmount: gstAmt,
        summary: `Invalid GSTIN format/checksum "${pGstin}" on taxable ${v.voucher_type} — risks ITC disallowance or ASMT-10 scrutiny.`,
      });
    }

    // 2. Unpaid purchase > 180 days with ITC -> Rule 37 / DRC-01C reversal risk
    if (
      (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") &&
      v.is_eligible_for_itc !== false &&
      gstAmt > 0 &&
      !v.is_import &&
      !v.is_rcm &&
      String(v.payment_status || "").toUpperCase() !== "PAID"
    ) {
      const postMs = Date.parse(`${String(v.posting_date || "").slice(0, 10)}T00:00:00Z`);
      if (Number.isFinite(postMs)) {
        const ageDays = Math.floor((asOfMs - postMs) / 86400000);
        if (ageDays > 180) {
          triggers.push({
            id: `risk-r37-${v.id}`,
            likelyNoticeForm: "DRC-01C",
            severity: "HIGH",
            voucherNumber: vNo,
            period,
            riskAmount: gstAmt,
            summary: `Rule 37: Purchase unpaid for ${ageDays} days (>180d) — reverse ITC ₹${gstAmt.toLocaleString("en-IN")} with Sec 50 interest.`,
          });
        }
      }
    }

    // 3. Taxable purchase missing supplier GSTIN -> DRC-01C (GSTR-2B absent)
    if (v.voucher_type === "PURCHASE" && gstAmt > 0 && !v.is_import && !v.is_rcm && !pGstin) {
      triggers.push({
        id: `risk-nogstin-${v.id}`,
        likelyNoticeForm: "DRC-01C",
        severity: "MEDIUM",
        voucherNumber: vNo,
        period,
        riskAmount: gstAmt,
        summary: `Taxable Purchase missing Supplier GSTIN — cannot appear in GSTR-2B (DRC-01C mismatch trigger).`,
      });
    }

    // 4. Rule 138 E-Way Bill check: Goods Sales > ₹50,000 missing EWB number (MOV-07 / Sec 129 detention risk)
    if (
      v.voucher_type === "SALES" &&
      totAmt > 50000 &&
      !v.eway_bill_no &&
      gstAmt > 0
    ) {
      triggers.push({
        id: `risk-ewb-${v.id}`,
        likelyNoticeForm: "DRC-01",
        severity: "MEDIUM",
        voucherNumber: vNo,
        period,
        riskAmount: totAmt,
        summary: `Rule 138: Taxable Sale ₹${totAmt.toLocaleString("en-IN")} > ₹50,000 without E-Way Bill No. (verify goods vs service supply).`,
      });
    }

    if (triggers.length >= 25) break;
  }

  return triggers;
}

function parseCsvLineLoose(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQ = !inQ;
      }
    } else if (ch === delim && !inQ) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function cleanNumSigned(raw: unknown): number {
  const s = String(raw ?? "").replace(/[₹,\s]/g, "").trim();
  if (!s || s === "-" || s === "—") return 0;
  const n = Number(s);
  return Number.isFinite(n) ? round2(n) : 0;
}

function inferMmYyyyFromDateOrPeriod(raw: string, fallback: string): string {
  const s = (raw || "").trim();
  const mm6 = s.match(/^(0[1-9]|1[0-2])(20\d{2})$/);
  if (mm6) return `${mm6[1]}${mm6[2]}`;
  const dmy = s.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})\b/);
  if (dmy) return `${dmy[2].padStart(2, "0")}${dmy[3]}`;
  const ymd = s.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  if (ymd) return `${ymd[2].padStart(2, "0")}${ymd[1]}`;
  return /^(0[1-9]|1[0-2])20\d{2}$/.test(fallback) ? fallback : "012026";
}

/**
 * Parses official GSTN Portal CSV / TSV / JSON exports for ALL 5 GST Electronic Ledgers:
 * CREDIT (PMT-02), CASH (PMT-05), LIABILITY (PMT-01), REVERSAL (4B2/4D1), RCM (Sec 9(3)/9(4)).
 */
export function parseGstElectronicLedgerPayload(
  ledgerType: GstElectronicLedgerType,
  rawText: string,
  fallbackPeriod: string,
  sourceFile = ""
): {
  entries: GstImportedLedgerEntry[];
  summaryMatrix: GstTaxHeadMatrix;
  detectedPeriod: string;
} {
  const text = (rawText || "").replace(/^\uFEFF/, "").trim();
  const nowIso = new Date().toISOString();
  const entries: GstImportedLedgerEntry[] = [];
  let sumI = 0, sumC = 0, sumS = 0, sumCs = 0;
  let lastBalI: number | null = null;
  let lastBalC: number | null = null;
  let lastBalS: number | null = null;
  let lastBalCs: number | null = null;
  let detectedPeriod = inferMmYyyyFromDateOrPeriod(fallbackPeriod, fallbackPeriod);

  if (!text) {
    return { entries: [], summaryMatrix: { igst: 0, cgst: 0, sgst: 0, cess: 0 }, detectedPeriod };
  }

  // 1. JSON mode (official GSTN / GSP ledger JSON or custom balance JSON)
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const parsedJson = JSON.parse(text) as unknown;
      const bal = parsePortalLedgerBalances(parsedJson);
      if (bal) {
        const picked =
          ledgerType === "CASH"
            ? { igst: bal.cash.igst, cgst: bal.cash.cgst, sgst: bal.cash.sgst, cess: bal.cash.cess }
            : ledgerType === "LIABILITY"
              ? { igst: bal.liabilityTotal, cgst: 0, sgst: 0, cess: 0 }
              : { igst: bal.credit.igst, cgst: bal.credit.cgst, sgst: bal.credit.sgst, cess: bal.credit.cess };
        const tot = round2(picked.igst + picked.cgst + picked.sgst + picked.cess);
        if (tot > 0) {
          entries.push({
            id: `ledg_${ledgerType.toLowerCase()}_bal_0`,
            ledgerType,
            period: detectedPeriod,
            date: "",
            refNo: `${ledgerType}-BAL-${detectedPeriod}`,
            description: `${bal.sourceLabel} closing/summary balance`,
            drCr: "BAL",
            igst: picked.igst,
            cgst: picked.cgst,
            sgst: picked.sgst,
            cess: picked.cess,
            total: tot,
            closingTotal: tot,
            sourceFile,
            importedAt: nowIso,
          });
        }
        return { entries, summaryMatrix: picked, detectedPeriod };
      }

      const obj = (Array.isArray(parsedJson) ? { entries: parsedJson } : parsedJson) as Record<string, unknown>;
      const dataNode = (obj.data && typeof obj.data === "object" ? obj.data : obj) as Record<string, unknown>;
      const arr = (
        Array.isArray(parsedJson)
          ? parsedJson
          : Array.isArray(dataNode.tr)
            ? dataNode.tr
            : Array.isArray(dataNode.entries)
              ? dataNode.entries
              : Array.isArray(dataNode.itc_tr)
                ? dataNode.itc_tr
                : Array.isArray(dataNode.cash_tr)
                  ? dataNode.cash_tr
                  : Array.isArray(dataNode.liab_tr)
                    ? dataNode.liab_tr
                    : []
      ) as Array<Record<string, unknown>>;

      arr.slice(0, 500).forEach((row, idx) => {
        const igst = cleanNumSigned(row.igst ?? row.iamt ?? row.i_amt ?? row.integratedTax);
        const cgst = cleanNumSigned(row.cgst ?? row.camt ?? row.c_amt ?? row.centralTax);
        const sgst = cleanNumSigned(row.sgst ?? row.samt ?? row.s_amt ?? row.stateTax);
        const cess = cleanNumSigned(row.cess ?? row.csamt ?? row.cs_amt);
        const total = round2(cleanNumSigned(row.total ?? row.tot_tr_amt) || igst + cgst + sgst + cess);
        if (total === 0 && igst === 0 && cgst === 0 && sgst === 0) return;
        const dt = String(row.dt ?? row.date ?? row.tr_dt ?? "").trim();
        const rowPer = inferMmYyyyFromDateOrPeriod(String(row.ret_period ?? row.period ?? dt), detectedPeriod);
        if (idx === 0) detectedPeriod = rowPer;
        const typ = String(row.tr_typ ?? row.trTyp ?? row.drCr ?? row.type ?? "CR").toUpperCase();
        const drCr: "DR" | "CR" | "BAL" = typ.includes("DR") || typ.includes("DEBIT") ? "DR" : typ.includes("BAL") ? "BAL" : "CR";
        const balTot = cleanNumSigned(row.bal ?? row.closingBalance ?? row.tot_rng_bal);
        entries.push({
          id: `ledg_${ledgerType.toLowerCase()}_${idx}`,
          ledgerType,
          period: rowPer,
          date: dt,
          refNo: String(row.ref_no ?? row.refNo ?? row.arn ?? row.cpin ?? "").trim().slice(0, 64),
          description: String(row.desc ?? row.description ?? row.remark ?? typ).trim().slice(0, 180),
          drCr,
          igst: Math.abs(igst),
          cgst: Math.abs(cgst),
          sgst: Math.abs(sgst),
          cess: Math.abs(cess),
          total: Math.abs(total),
          closingTotal: balTot || undefined,
          sourceFile,
          importedAt: nowIso,
        });
        if (drCr !== "DR") {
          sumI += Math.abs(igst);
          sumC += Math.abs(cgst);
          sumS += Math.abs(sgst);
          sumCs += Math.abs(cess);
        }
      });
      return {
        entries,
        summaryMatrix: { igst: round2(sumI), cgst: round2(sumC), sgst: round2(sumS), cess: round2(sumCs) },
        detectedPeriod,
      };
    } catch {
      return { entries: [], summaryMatrix: { igst: 0, cgst: 0, sgst: 0, cess: 0 }, detectedPeriod };
    }
  }

  // 2. CSV / TSV mode (official GSTN Portal Electronic Ledger downloads)
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length < 2) {
    return { entries: [], summaryMatrix: { igst: 0, cgst: 0, sgst: 0, cess: 0 }, detectedPeriod };
  }
  const delim = lines[0].includes("\t") && !lines[0].includes(",") ? "\t" : ",";
  let headerIdx = -1;
  let headers: string[] = [];
  for (let i = 0; i < Math.min(lines.length, 15); i += 1) {
    const cols = parseCsvLineLoose(lines[i], delim).map((c) => c.toLowerCase());
    const joined = cols.join(" ");
    if (/(igst|integrated|cgst|central|sgst|state|cess|debit|credit|balance|amount)/.test(joined) && cols.length >= 3) {
      headerIdx = i;
      headers = cols;
      break;
    }
  }
  if (headerIdx < 0) {
    return { entries: [], summaryMatrix: { igst: 0, cgst: 0, sgst: 0, cess: 0 }, detectedPeriod };
  }

  const findCol = (re: RegExp, exclude?: RegExp) =>
    headers.findIndex((h) => re.test(h) && (!exclude || !exclude.test(h)));

  const dateCol = findCol(/date|dt\b/);
  const periodCol = findCol(/period|tax\s*period|ret_period|month/);
  const refCol = findCol(/ref|reference|arn|cpin|cin|challan/);
  const descCol = findCol(/desc|particular|transaction\s*type|nature|remark|liab/);
  const typeCol = findCol(/dr\/cr|drcr|debit\/credit|^type$/);
  const igstCol = findCol(/igst|integrated/, /bal/);
  const cgstCol = findCol(/cgst|central/, /bal/);
  const sgstCol = findCol(/sgst|utgst|state/, /bal/);
  const cessCol = findCol(/cess/, /bal/);
  const totalCol = findCol(/^total$|total\s*tax|amount/, /bal/);
  const balIgstCol = findCol(/(bal|closing).*(igst|integrated)|(igst|integrated).*(bal|closing)/);
  const balCgstCol = findCol(/(bal|closing).*(cgst|central)|(cgst|central).*(bal|closing)/);
  const balSgstCol = findCol(/(bal|closing).*(sgst|state)|(sgst|state).*(bal|closing)/);
  const balCessCol = findCol(/(bal|closing).*cess|cess.*(bal|closing)/);
  const balTotCol = findCol(/closing\s*bal|^balance$|total\s*bal/);

  for (let i = headerIdx + 1; i < Math.min(lines.length, 600); i += 1) {
    const cols = parseCsvLineLoose(lines[i], delim);
    if (cols.length < 2) continue;
    const rawDesc = descCol >= 0 ? cols[descCol] || "" : cols.slice(0, 2).join(" ");
    const rawDt = dateCol >= 0 ? cols[dateCol] || "" : "";
    const rawPer = periodCol >= 0 ? cols[periodCol] || "" : "";
    const rowPer = inferMmYyyyFromDateOrPeriod(rawPer || rawDt, detectedPeriod);
    if (entries.length === 0 && (rawPer || rawDt)) detectedPeriod = rowPer;

    const igst = igstCol >= 0 ? cleanNumSigned(cols[igstCol]) : 0;
    const cgst = cgstCol >= 0 ? cleanNumSigned(cols[cgstCol]) : 0;
    const sgst = sgstCol >= 0 ? cleanNumSigned(cols[sgstCol]) : 0;
    const cess = cessCol >= 0 ? cleanNumSigned(cols[cessCol]) : 0;
    const tot = totalCol >= 0 ? cleanNumSigned(cols[totalCol]) : round2(igst + cgst + sgst + cess);

    const bI = balIgstCol >= 0 ? cleanNumSigned(cols[balIgstCol]) : null;
    const bC = balCgstCol >= 0 ? cleanNumSigned(cols[balCgstCol]) : null;
    const bS = balSgstCol >= 0 ? cleanNumSigned(cols[balSgstCol]) : null;
    const bCs = balCessCol >= 0 ? cleanNumSigned(cols[balCessCol]) : null;
    const bTot = balTotCol >= 0 ? cleanNumSigned(cols[balTotCol]) : undefined;

    if (bI !== null) lastBalI = bI;
    if (bC !== null) lastBalC = bC;
    if (bS !== null) lastBalS = bS;
    if (bCs !== null) lastBalCs = bCs;

    const isClosingRow = /closing\s*bal/i.test(rawDesc);
    const typRaw = typeCol >= 0 ? (cols[typeCol] || "").toUpperCase() : rawDesc.toUpperCase();
    const drCr: "DR" | "CR" | "BAL" = isClosingRow
      ? "BAL"
      : typRaw.includes("DEBIT") || typRaw === "DR" || typRaw.includes("UTILIZ") || typRaw.includes("PAYMENT")
        ? "DR"
        : "CR";

    if (tot === 0 && igst === 0 && cgst === 0 && sgst === 0 && !bTot) continue;

    entries.push({
      id: `ledg_${ledgerType.toLowerCase()}_${i}`,
      ledgerType,
      period: rowPer,
      date: rawDt,
      refNo: refCol >= 0 ? (cols[refCol] || "").slice(0, 64) : "",
      description: rawDesc.slice(0, 180) || `${ledgerType} Entry`,
      drCr,
      igst: Math.abs(igst),
      cgst: Math.abs(cgst),
      sgst: Math.abs(sgst),
      cess: Math.abs(cess),
      total: Math.abs(tot),
      closingTotal: bTot,
      sourceFile,
      importedAt: nowIso,
    });

    if (isClosingRow) {
      lastBalI = Math.abs(igst);
      lastBalC = Math.abs(cgst);
      lastBalS = Math.abs(sgst);
      lastBalCs = Math.abs(cess);
    } else if (drCr !== "DR") {
      sumI += Math.abs(igst);
      sumC += Math.abs(cgst);
      sumS += Math.abs(sgst);
      sumCs += Math.abs(cess);
    }
  }

  // Prefer official Closing Balance columns if present; else sum of CR/inflow rows
  const summaryMatrix: GstTaxHeadMatrix =
    lastBalI !== null || lastBalC !== null || lastBalS !== null
      ? {
          igst: round2(lastBalI ?? 0),
          cgst: round2(lastBalC ?? 0),
          sgst: round2(lastBalS ?? 0),
          cess: round2(lastBalCs ?? 0),
        }
      : { igst: round2(sumI), cgst: round2(sumC), sgst: round2(sumS), cess: round2(sumCs) };

  return { entries, summaryMatrix, detectedPeriod };
}
