export interface AbcSubsidiaryBlueprint {
  code: string;
  xmlFile: string;
  name: string;
  shortName: string;
  gstin: string;
  pan: string;
  stateCode: string;
  xmlMode: "FULL_MASTERS_AND_VOUCHERS" | "VOUCHER_ONLY_AUTO_SYNTHESIS";
  businessFocus: string;
  tradingAndMachineryProfile: string;
  expectedVouchers: number;
  expectedItems: number;
  expectedLedgers: number;
  dateRangeHint: string;
  enableModules: {
    gst: boolean;
    tds: boolean;
    inventory: boolean;
    importExport: boolean;
    manufacturing: boolean;
    costingTracking: boolean;
    indAsStandards: boolean;
  };
}

export const ABC_HOLDING_PROFILE = {
  tenantName: "ABC",
  tenantCode: "ABC",
  entityCode: "ABC00",
  entityName: "ABC",
  legalName: "ABC Group Holding Company",
  branchName: "Group Holding HQ",
  stateCode: "07",
  relationshipRole: "PARENT_HOLDING" as const,
  legalConstitution: "PRIVATE_LIMITED" as const,
  financialYearStart: "2026-04-01",
  financialYearEnd: "2027-03-31",
  booksBeginningFrom: "2019-04-01",
  description:
    "Main Holding Company uniting independent GST/Non-GST Trading, Import/Export, and Machinery/Manufacturing subsidiaries discovered from /xml/, with PAN-based cross-subsidiary party consolidation and centralized ML intelligence.",
};

export const ABC_MACHINERY_AND_TRADING_ACCOUNTS = [
  {
    gl_code: "140100",
    name: "Plant & Machinery (15% WDV Block)",
    account_group: "ASSET" as const,
    sub_group: "Fixed Assets",
    parent_group_name: "Fixed Assets",
  },
  {
    gl_code: "140200",
    name: "Tools, Dies & Equipment (15% WDV)",
    account_group: "ASSET" as const,
    sub_group: "Fixed Assets",
    parent_group_name: "Fixed Assets",
  },
  {
    gl_code: "140300",
    name: "Computers & Automation Hardware (40% WDV)",
    account_group: "ASSET" as const,
    sub_group: "Fixed Assets",
    parent_group_name: "Fixed Assets",
  },
  {
    gl_code: "540100",
    name: "Machinery Repairs, AMC & Power",
    account_group: "EXPENSE" as const,
    sub_group: "Direct Expenses",
    parent_group_name: "Direct Expenses",
  },
  {
    gl_code: "540200",
    name: "Depreciation on Plant & Machinery (Sec 32 / Sch II)",
    account_group: "EXPENSE" as const,
    sub_group: "Indirect Expenses",
    parent_group_name: "Indirect Expenses",
  },
];

export const ABC_INFRASTRUCTURE_PHASES = [
  {
    phase: 1,
    code: "SCHEMA_INDEX",
    title: "PostgreSQL Multi-Subsidiary Schema & PAN Indexes",
    summary:
      "Entity-scoped replacement safety, PAN indexes on party_profiles & vouchers, and cross-subsidiary SQL aggregation.",
    statusLabel: "Ready in Schema",
  },
  {
    phase: 2,
    code: "HOLDING_TREE",
    title: "ABC Main Holding Company + Linked XML Subsidiaries",
    summary:
      "Root Holding ABC (ABC00) links all discovered SUBSIDIARY companies, each with separate GSTIN, PAN, Books, COA, Items & paired 1901xx Inter-Co Current A/c.",
    statusLabel: "Blueprint Staged",
  },
  {
    phase: 3,
    code: "TRADING_MACHINES",
    title: "Trading Account + Plant & Machinery (15% WDV / Ind AS 16)",
    summary:
      "Provision Trading Gross Profit tracking, Manufacturing/BOM toggles, and Plant & Machinery fixed-asset depreciation blocks across ABC and every subsidiary.",
    statusLabel: "Blueprint Staged",
  },
  {
    phase: 4,
    code: "XML_DRY_RUN_AND_SYNTH",
    title: "Two-Pass Streaming XML Dry-Run & Auto-Master Synthesis",
    summary:
      "Stream-verify every XML in /xml/ (0 OOM) and auto-synthesize missing Ledgers/Items/Parties for voucher-only XML exports before live DB writes.",
    statusLabel: "Dry-Run Pipeline Ready",
  },
  {
    phase: 5,
    code: "PAN_CONSOLIDATION",
    title: "PAN-Based Cross-Subsidiary Party Ledger & Decision Engine",
    summary:
      "Match same parties across different subsidiaries via 10-char PAN extracted from GSTIN -> unified Dr/Cr exposure, 180-day risk & chronological ledger.",
    statusLabel: "Engine Built",
  },
  {
    phase: 6,
    code: "ML_AND_MACHINES_TRAIN",
    title: "17-Model ML Training + Dual-Loop Verifier + PyTorch + Local Ollama",
    summary:
      "Retrain ml_model_registry on multi-subsidiary vouchers, run Executor/Verifier 7-check audit, export PyTorch BIO JSONL & run RegCheck Gemma 4.",
    statusLabel: "Pipeline Ready",
  },
];

export const ABC_ML_AND_MACHINE_PIPELINE = {
  dbModelsCount: 17,
  dbModelsList: [
    "central_orchestrator",
    "accounting_pattern_learner",
    "domain_knowledge_model",
    "multi_erp_knowledge_executor",
    "erp_knowledge_verifier",
    "hsn_ml",
    "gst_ml",
    "tds_ml",
    "tcs_ml",
    "income_tax_ml",
    "ind_as_ml",
    "esi_epf_ml",
    "msme_companies_ml",
    "sale_of_goods_ml",
    "cost_accounting_ml",
    "financial_management_ml",
    "vehicle_eway_ml",
  ],
  pytorchScript:
    "python -m ml.invoice_pytorch.train_and_map --data ml/invoice_pytorch/data/abc_subsidiaries_invoices.jsonl --epochs 12",
  ollamaProfiles: [
    "myaccount-ca-gemma",
    "myaccount-erp-executor",
    "myaccount-erp-verifier",
    "myaccount-reg-auditor",
  ],
  statisticalAudits: [
    "Benford First-Digit Chi-Square (SA 240)",
    "Purchase Rate Z-Score Outliers (SA 520)",
  ],
};

export function deriveCompanyCodeFromNameOrFile(companyName: string, fileName: string, usedCodes: Set<string>): string {
  const words = companyName
    .replace(/[^A-Za-z0-9\s]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let base = "";
  if (words.length >= 2) {
    base = words
      .slice(0, 3)
      .map((w) => w[0])
      .join("")
      .toUpperCase();
  }
  if (base.length < 3) {
    base = fileName
      .replace(/\.xml$/i, "")
      .replace(/[^A-Za-z0-9]/g, "")
      .slice(0, 4)
      .toUpperCase();
  }
  if (!base) base = "SUB";
  let candidate = base.slice(0, 6);
  let idx = 2;
  while (usedCodes.has(candidate)) {
    candidate = `${base.slice(0, 4)}${idx++}`;
  }
  usedCodes.add(candidate);
  return candidate;
}
