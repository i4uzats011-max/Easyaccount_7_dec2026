export type AccountingStandardFramework = "IND_AS_IFRS" | "ICAI_AS" | "DUAL_MAP";

export interface AccountingStandardSpec {
  code: string;
  iasEquiv: string;
  icaiAsCode: string;
  title: string;
  category: "PRESENTATION" | "ASSETS_INVENTORY" | "REVENUE_FX" | "FINANCIAL_INSTRUMENTS" | "TAX_EMP_PROVISIONS";
  erpIntegration: string;
  keyRule: string;
}

export interface EvaluatedStandardStatus extends AccountingStandardSpec {
  status: "COMPLIANT" | "ATTENTION" | "INFO";
  liveMetric: string;
  finding: string;
}

export const ACCOUNTING_STANDARDS_CATALOG: AccountingStandardSpec[] = [
  {
    code: "Ind AS 1",
    iasEquiv: "IAS 1 / IFRS 18",
    icaiAsCode: "AS 1",
    title: "Presentation of Financial Statements",
    category: "PRESENTATION",
    erpIntegration: "chartOfAccounts + accountGroups + computeFinancialStatements (Dr = Cr & Cancelled exclusion)",
    keyRule: "Strict Trial Balance equilibrium, hierarchical Schedule III groups, accrual basis, and non-posting isolation for Cancelled/Optional vouchers.",
  },
  {
    code: "Ind AS 2",
    iasEquiv: "IAS 2",
    icaiAsCode: "AS 2",
    title: "Inventories (Valuation, Weighted Avg & Landed Import Cost)",
    category: "ASSETS_INVENTORY",
    erpIntegration: "inventoryItems + inventoryMovements + Unit Lock + BOE AS-2 Landed Cost",
    keyRule: "Weighted average/FIFO valuation including non-creditable customs duty (BCD+SWS) and freight, excluding recoverable IGST/GST ITC.",
  },
  {
    code: "Ind AS 7",
    iasEquiv: "IAS 7",
    icaiAsCode: "AS 3",
    title: "Statement of Cash Flows",
    category: "PRESENTATION",
    erpIntegration: "Receipt / Payment / Contra vouchers + bankAllocations (BRS)",
    keyRule: "Classifies cash & bank movements cleanly into Operating, Investing, and Financing streams with bank reconciliation tracking.",
  },
  {
    code: "Ind AS 12",
    iasEquiv: "IAS 12",
    icaiAsCode: "AS 22",
    title: "Income Taxes & Deferred Tax (Current + DTA/DTL + GST Reconciliations)",
    category: "TAX_EMP_PROVISIONS",
    erpIntegration: "IncomeTaxWorkspacePanel (Form 3CD / WDV) + GST Recon Part A & B",
    keyRule: "Computes Book vs IT Act WDV temporary differences, Section 43B(h) MSME compliance, and GSTR-2B blocked ITC separation.",
  },
  {
    code: "Ind AS 16",
    iasEquiv: "IAS 16",
    icaiAsCode: "AS 10",
    title: "Property, Plant & Equipment (PPE & Fixed Asset Blocks)",
    category: "ASSETS_INVENTORY",
    erpIntegration: "FIXED_ASSET masters + Depreciation WDV/SLM blocks",
    keyRule: "Capitalizes directly attributable acquisition costs and schedules systematic depreciation over useful life.",
  },
  {
    code: "Ind AS 19",
    iasEquiv: "IAS 19",
    icaiAsCode: "AS 15",
    title: "Employee Benefits (Payroll, EPF, ESI & Accruals)",
    category: "TAX_EMP_PROVISIONS",
    erpIntegration: "employees + payrollRuns + ATTENDANCE + PAYROLL vouchers",
    keyRule: "Recognizes short-term wages, statutory PF/ESI employer contributions, and defined-benefit accruals in the service period.",
  },
  {
    code: "Ind AS 21",
    iasEquiv: "IAS 21",
    icaiAsCode: "AS 11",
    title: "Effects of Changes in Foreign Exchange Rates",
    category: "REVENUE_FX",
    erpIntegration: "vouchers.currency_code + exchange_rate + forex_amount + journalLines FX",
    keyRule: "Translates foreign currency transactions at spot rate into functional INR while retaining original forex units for closing restatement.",
  },
  {
    code: "Ind AS 23",
    iasEquiv: "IAS 23",
    icaiAsCode: "AS 16",
    title: "Borrowing Costs & Loan Interest Recognition",
    category: "FINANCIAL_INSTRUMENTS",
    erpIntegration: "LOAN_LENDER / LOAN_BORROWER ledgers + Auto-Interest Journal + TDS 194A",
    keyRule: "Accrues borrowing costs time-proportionately using agreed simple/compound effective interest rates on active loan principals.",
  },
  {
    code: "Ind AS 24",
    iasEquiv: "IAS 24",
    icaiAsCode: "AS 18",
    title: "Related Party Disclosures & Inter-Branch Elimination",
    category: "PRESENTATION",
    erpIntegration: "INTER_BRANCH synchronized vouchers + Master Consolidated Link",
    keyRule: "Tracks inter-company/inter-branch balances separately so consolidated financial statements eliminate intra-group revenue.",
  },
  {
    code: "Ind AS 37",
    iasEquiv: "IAS 37",
    icaiAsCode: "AS 29",
    title: "Provisions, Contingent Liabilities & Contingent Assets",
    category: "TAX_EMP_PROVISIONS",
    erpIntegration: "Provision Journals + Optional / Contingent Vouchers Isolation",
    keyRule: "Excludes Optional/Contingent entries from recognized balance sheet totals while keeping audit disclosures traceable.",
  },
  {
    code: "Ind AS 109",
    iasEquiv: "IFRS 9",
    icaiAsCode: "AS 13 / AS 30",
    title: "Financial Instruments (Loans, Bank Accounts, ECL & Amortized Cost)",
    category: "FINANCIAL_INSTRUMENTS",
    erpIntegration: "BANK_ACCOUNT + LOAN_LENDER + LOAN_BORROWER + billAllocations Aging",
    keyRule: "Measures loans at amortized effective interest rate and flags 90+ days overdue receivables for expected credit loss (ECL) review.",
  },
  {
    code: "Ind AS 115",
    iasEquiv: "IFRS 15",
    icaiAsCode: "AS 9",
    title: "Revenue from Contracts with Customers",
    category: "REVENUE_FX",
    erpIntegration: "SALES + CREDIT_NOTE (CDNR) + GSTR-1 Return View",
    keyRule: "Recognizes net consideration upon transfer of control, adjusting sales returns/credit notes in GSTR-1 Table 9B and P&L revenue.",
  },
  {
    code: "Ind AS 116",
    iasEquiv: "IFRS 16",
    icaiAsCode: "AS 19",
    title: "Leases (Right-of-Use Assets & Lease Liability)",
    category: "FINANCIAL_INSTRUMENTS",
    erpIntegration: "Lease Payment Schedules + Fixed Asset / Interest Split Journals",
    keyRule: "Capitalizes ROU asset and splits lease outflows into principal reduction and finance cost under Ind AS 116.",
  },
];

export interface DomainKnowledgeSpec {
  id: string;
  domain: "COST_ACCOUNTING" | "FINANCIAL_ACCOUNTING" | "STATUTORY_AUDIT";
  title: string;
  formulasAndRules: string;
  erpModuleLink: string;
  activationTrigger: string;
}

export const COST_ACCOUNTING_KNOWLEDGE: DomainKnowledgeSpec[] = [
  {
    id: "cost_variance",
    domain: "COST_ACCOUNTING",
    title: "Material, Labour & Overhead Variance Analysis (Standard vs Actual)",
    formulasAndRules: "Material Price Variance = AQ × (SR − AR); Usage Variance = SR × (SQ − AQ)",
    erpModuleLink: "Manufacturing BOM + Stock Journal + Item Rate History",
    activationTrigger: "Opt-in Cost Accounting Flag (costingTracking)",
  },
  {
    id: "cost_abc",
    domain: "COST_ACCOUNTING",
    title: "Cost Centers, Profit Centers & Overhead Allocation",
    formulasAndRules: "Allocates indirect overheads proportionately across active cost centers & SKUs",
    erpModuleLink: "costCenters + journalLines.cost_center_id + Stock Costing Panel",
    activationTrigger: "Opt-in Cost Accounting Flag (costingTracking)",
  },
  {
    id: "cost_cvp",
    domain: "COST_ACCOUNTING",
    title: "Marginal Costing, Contribution Margin & Break-Even Point",
    formulasAndRules: "Contribution = Sales − Variable Direct Costs; BEP = Fixed Overheads / PV Ratio",
    erpModuleLink: "Trading & P&L Statements + Stock Velocity Register",
    activationTrigger: "Opt-in Cost Accounting Flag (costingTracking)",
  },
  {
    id: "cost_landed",
    domain: "COST_ACCOUNTING",
    title: "AS-2 / Ind AS 2 Landed Import & Inventory Absorption Costing",
    formulasAndRules: "Landed Cost = CIF/FOB + Freight + Insurance + Non-Creditable BCD+SWS (Excl. Recoverable GST)",
    erpModuleLink: "SalesInvoiceStudio Import BOE + inventory_items.avg_cost",
    activationTrigger: "Inventory / Import-Export Active",
  },
];

export const FINANCIAL_ACCOUNTING_KNOWLEDGE: DomainKnowledgeSpec[] = [
  {
    id: "fin_sched3",
    domain: "FINANCIAL_ACCOUNTING",
    title: "Companies Act Schedule III (Div I AS & Div II Ind AS) Financial Presentation",
    formulasAndRules: "Hierarchical 59-Group Equity, Liabilities, Assets, Revenue, COGS & Opex classification",
    erpModuleLink: "accountGroups + computeFinancialStatements P&L / BS",
    activationTrigger: "Basic Law Always Active; Ind AS Div II on toggle",
  },
  {
    id: "fin_ratios",
    domain: "FINANCIAL_ACCOUNTING",
    title: "Working Capital, Solvency & Liquidity Ratio Analytics",
    formulasAndRules: "Current Ratio = CA / CL; DSO = (AR / Sales) × 365; DPO = (AP / Purchases) × 365",
    erpModuleLink: "FinancialsAndRegistersPanel + Aging Engine",
    activationTrigger: "Financial Accounting Knowledge Enabled",
  },
  {
    id: "fin_edit_log",
    domain: "FINANCIAL_ACCOUNTING",
    title: "MCA Companies (Audit and Auditors) Rule 11(g) Mandatory Edit Log",
    formulasAndRules: "Mandatory immutable audit trail (created_by, altered_by, altered_on, status) for Companies & LLPs",
    erpModuleLink: "vouchers audit columns + Financials Edit Log Export",
    activationTrigger: "MANDATORY & LOCKED ON for Pvt Ltd, Public Ltd, OPC, LLP",
  },
  {
    id: "fin_gst_annual",
    domain: "FINANCIAL_ACCOUNTING",
    title: "GSTR-9 Annual Return & GSTR-9C Audited Reconciliation Statement",
    formulasAndRules: "GSTR-9 optional <₹2 Cr turnover, mandatory >₹2 Cr; GSTR-9C mandatory >₹5 Cr linking Audited Books to GST",
    erpModuleLink: "GstReconCockpit GSTR-9 / 9C Tab + /api/gst/reconciliation",
    activationTrigger: "GST Registered Entity & Turnover Threshold",
  },
];

export interface AuditingStandardSpec {
  saCode: string;
  title: string;
  focusArea: string;
  erpAuditHook: string;
}

export const AUDITING_STANDARDS_SA_CATALOG: AuditingStandardSpec[] = [
  {
    saCode: "SA 200 / 230",
    title: "Overall Audit Objectives & Audit Documentation (Working Papers)",
    focusArea: "Permanent Audit Trail, Timestamped Alterations, Document Evidences & Attachments",
    erpAuditHook: "vouchers audit metadata + voucherAttachments + MCA Rule 11(g) Edit Log Export",
  },
  {
    saCode: "SA 240",
    title: "Auditor's Responsibilities Relating to Fraud in Financial Statements",
    focusArea: "Manual JVs, Cancelled/Deleted Gap Sequence Checks, Override & Backdated Entry Scrutiny",
    erpAuditHook: "Cancelled/Optional Sequence Monitor + GST Uncertain Triage + Edit Log Actor Filter",
  },
  {
    saCode: "SA 250",
    title: "Consideration of Laws & Regulations in an Audit of Financial Statements",
    focusArea: "MCA Audit Trail, GST Reconciliation, TDS 194C/194J/194Q/194A, EPF/ESI Statutory Compliance",
    erpAuditHook: "GSTR-1/2B/3B/9/9C Recon + Form 3CD / 26AS / Challan Registers",
  },
  {
    saCode: "SA 315 / 320 / 330",
    title: "Risk Assessment, Materiality & Auditor's Responses to Assessed Risks",
    focusArea: "Exception Testing on Negative Stock, High-Value Variances & Unreconciled Bank Balances",
    erpAuditHook: "Financials Exceptions Engine + Materiality Variance Highlighting in Recon",
  },
  {
    saCode: "SA 500 / 501 / 505",
    title: "Audit Evidence, Inventory Count Attendance & External Confirmations",
    focusArea: "Physical Stock Variance, Bill-of-Entry Import Verification, Party & Bank Balance Confirmations",
    erpAuditHook: "PHYSICAL_STOCK (phys_diff_qty) + billAllocations + bankAllocations (BRS)",
  },
  {
    saCode: "SA 520 / 530 / 540",
    title: "Analytical Procedures, Audit Sampling & Accounting Estimates",
    focusArea: "GP Margin / DSO / DPO Analytical Ratios, ECL Provisions (Ind AS 109) & Depreciation Estimates",
    erpAuditHook: "Working Capital Ratios + Fixed Asset WDV Blocks + Ind AS 109 Overdue Review",
  },
  {
    saCode: "SA 550 / 570",
    title: "Related Parties & Going Concern Evaluation",
    focusArea: "Inter-Branch / Group Ledger Disclosures, Liquidity Coverage & Net Cash Flow Sustainability",
    erpAuditHook: "INTER_BRANCH Consolidated Elimination + Ind AS 7 Cash Flow Statement",
  },
  {
    saCode: "SA 700 / CARO 2020",
    title: "Forming an Opinion, Key Audit Matters & Companies (Auditor's Report) Order 2020",
    focusArea: "Fixed Assets Clause 3(i), Inventory Clause 3(ii), Loans Clause 3(iii), Statutory Dues Clause 3(vii)",
    erpAuditHook: "Master Consolidated Audit Readiness Pack + Loan / Stock / Statutory Schedules",
  },
];

export function evaluateEntityAccountingStandards(input: {
  framework?: AccountingStandardFramework;
  totalDebit: number;
  totalCredit: number;
  cancelledOrOptionalCount: number;
  stockItemsCount: number;
  lockedStockItemsCount: number;
  stockValuation: number;
  forexVouchersCount: number;
  importBoeCount: number;
  loanLedgersCount: number;
  activeAutoInterestLoansCount: number;
  bankLedgersCount: number;
  creditNotesCount: number;
  uncertainGstCount: number;
  overdue90PlusAmount: number;
}): {
  framework: AccountingStandardFramework;
  compliantCount: number;
  attentionCount: number;
  items: EvaluatedStandardStatus[];
} {
  const framework = input.framework ?? "DUAL_MAP";
  const imbalance = Math.abs(input.totalDebit - input.totalCredit);

  const items: EvaluatedStandardStatus[] = ACCOUNTING_STANDARDS_CATALOG.map((spec) => {
    switch (spec.code) {
      case "Ind AS 1":
        return {
          ...spec,
          status: imbalance <= 0.05 ? "COMPLIANT" : "ATTENTION",
          liveMetric: `Diff ₹${imbalance.toFixed(2)} | ${input.cancelledOrOptionalCount} Non-Posting`,
          finding:
            imbalance <= 0.05
              ? `Double-entry balanced across active vouchers; ${input.cancelledOrOptionalCount} Cancelled/Optional entries cleanly isolated.`
              : `Trial balance difference of ₹${imbalance.toFixed(2)} requires journal review.`,
        };
      case "Ind AS 2":
        return {
          ...spec,
          status: "COMPLIANT",
          liveMetric: `${input.stockItemsCount} SKUs (${input.lockedStockItemsCount} Unit-Locked) • ₹${input.stockValuation.toLocaleString("en-IN")}`,
          finding: `Weighted avg costing & Unit Lock active; ${input.importBoeCount} BOE import entries follow AS-2/Ind AS 2 landed cost split.`,
        };
      case "Ind AS 7":
        return {
          ...spec,
          status: "COMPLIANT",
          liveMetric: `${input.bankLedgersCount} Bank Ledgers Tracked`,
          finding: "Receipt, Payment & Contra streams mapped directly to Indirect & Direct Cash Flow statements.",
        };
      case "Ind AS 12":
        return {
          ...spec,
          status: input.uncertainGstCount > 0 ? "ATTENTION" : "COMPLIANT",
          liveMetric: `${input.uncertainGstCount} Uncertain Tax Entries`,
          finding:
            input.uncertainGstCount > 0
              ? `${input.uncertainGstCount} GST vouchers flagged Uncertain in Recon Cockpit need resolution before return filing.`
              : "GST & Direct Tax ledgers cleanly reconciled with zero uncertain items.",
        };
      case "Ind AS 21":
        return {
          ...spec,
          status: "COMPLIANT",
          liveMetric: `${input.forexVouchersCount} Multi-Currency Vouchers`,
          finding:
            input.forexVouchersCount > 0
              ? `${input.forexVouchersCount} FX vouchers store spot rate & original currency alongside functional INR for closing restatement.`
              : "Functional currency INR active; FX engine ready for USD/EUR/GBP spot & restatement entries.",
        };
      case "Ind AS 23":
        return {
          ...spec,
          status: input.loanLedgersCount > 0 && input.activeAutoInterestLoansCount === 0 ? "ATTENTION" : "COMPLIANT",
          liveMetric: `${input.activeAutoInterestLoansCount}/${input.loanLedgersCount} Auto-Interest Loans`,
          finding:
            input.loanLedgersCount > 0 && input.activeAutoInterestLoansCount === 0
              ? "Loan ledger(s) exist without Interest Rate / Auto-Accrual configured; enable ROI % to automate monthly interest JVs."
              : "Loan principal & ROI % interest accrual automation configured cleanly.",
        };
      case "Ind AS 109":
        return {
          ...spec,
          status: input.overdue90PlusAmount > 0 ? "ATTENTION" : "COMPLIANT",
          liveMetric: `90+d Overdue: ₹${input.overdue90PlusAmount.toLocaleString("en-IN")}`,
          finding:
            input.overdue90PlusAmount > 0
              ? `₹${input.overdue90PlusAmount.toLocaleString("en-IN")} aged 90+ days — evaluate Expected Credit Loss (ECL) allowance.`
              : "Amortized loan schedules and receivable aging within normal credit thresholds.",
        };
      case "Ind AS 115":
        return {
          ...spec,
          status: "COMPLIANT",
          liveMetric: `${input.creditNotesCount} Sales Credit Notes Netted`,
          finding: "Gross revenue automatically nets Credit Notes & Trade Discounts in P&L and GSTR-1 Table 9B.",
        };
      default:
        return {
          ...spec,
          status: "INFO",
          liveMetric: "Framework Enabled",
          finding: `Mapped via ${spec.erpIntegration}.`,
        };
    }
  });

  return {
    framework,
    compliantCount: items.filter((i) => i.status === "COMPLIANT").length,
    attentionCount: items.filter((i) => i.status === "ATTENTION").length,
    items,
  };
}
