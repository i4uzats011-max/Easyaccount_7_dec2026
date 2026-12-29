export type AssesseeFilingStatus = "PENDING" | "FILED" | "EVERIFY_PENDING";

export interface AssesseeClientRecord {
  id: string;
  codeNo: string;
  name: string;
  signingPerson: string;
  pan: string;
  clientGroup: string;
  mobile: string;
  email: string;
  constitution: string;
  itrForm: string;
  isDeactive: boolean;
  ayStatuses: Record<string, AssesseeFilingStatus>;
  remarks: string;
  updatedAt: string;
}

export interface EProceedingRecord {
  id: string;
  clientId: string;
  clientName: string;
  panMasked: string;
  section: "143(1)" | "143(2)" | "148" | "142(1)" | "154" | "133(6)" | "245" | "OTHER";
  din: string;
  ay: string;
  noticeDate: string;
  dueDate: string;
  status: "OPEN" | "SUBMITTED" | "CLOSED" | "APPEAL";
  remarks: string;
  updatedAt: string;
}

export const TAX_YEAR_OPTIONS = [
  { key: "AY_2024_25", label: "A.Y. 2024-25" },
  { key: "AY_2025_26", label: "A.Y. 2025-26" },
  { key: "AY_2026_27", label: "A.Y. 2026-27" },
  { key: "TY_2026_27", label: "Tax Year 2026-27" },
  { key: "TY_2027_28", label: "Tax Year 2027-28" },
] as const;

export const TDS_FORM_OPTIONS = [
  { key: "26Q", label: "Form 140 — 26Q Non-Salary" },
  { key: "24Q", label: "Form 138 — 24Q Salary" },
  { key: "27Q", label: "Form 144 — 27Q NRI" },
  { key: "27EQ", label: "Form 143 — 27EQ TCS" },
  { key: "24G", label: "Form 137 — 24G Govt" },
] as const;

export const TDS_QUARTERS = ["Q1", "Q2", "Q3", "Q4"] as const;

export function maskPan(pan: string): string {
  const clean = String(pan || "").trim().toUpperCase();
  if (clean.length < 6) return clean ? "•••••" : "—";
  return `•••••${clean.slice(5)}`;
}

export function getAssesseeStatusForYear(rec: AssesseeClientRecord, yearKey: string): AssesseeFilingStatus {
  return rec.ayStatuses?.[yearKey] || "PENDING";
}

export interface ParsedItrImportResult {
  name: string;
  pan: string;
  signingPerson: string;
  ay: string;
  itrForm: string;
  grossTotalIncome: number;
  totalDeductions: number;
  taxPayable: number;
  format: "JSON" | "XML";
}

function findDeepKey(obj: unknown, candidates: string[], depth = 0): unknown {
  if (!obj || typeof obj !== "object" || depth > 7) return undefined;
  const rec = obj as Record<string, unknown>;
  for (const k of Object.keys(rec)) {
    if (candidates.includes(k)) return rec[k];
  }
  for (const v of Object.values(rec)) {
    if (v && typeof v === "object") {
      const hit = findDeepKey(v, candidates, depth + 1);
      if (hit !== undefined && hit !== null && hit !== "") return hit;
    }
  }
  return undefined;
}

function xmlTagValue(xml: string, tags: string[]): string {
  for (const t of tags) {
    const re = new RegExp(`<(?:[a-zA-Z0-9_]+:)?${t}[^>]*>([^<]+)</(?:[a-zA-Z0-9_]+:)?${t}>`, "i");
    const m = xml.match(re);
    if (m?.[1]?.trim()) return m[1].trim();
  }
  return "";
}

export function parseItrJsonOrXml(rawText: string): ParsedItrImportResult | null {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{")) {
    try {
      const data = JSON.parse(trimmed) as Record<string, unknown>;
      const firstName = String(findDeepKey(data, ["FirstName"]) || "").trim();
      const middleName = String(findDeepKey(data, ["MiddleName"]) || "").trim();
      const surName = String(findDeepKey(data, ["SurNameOrOrgName", "AssesseeName", "FullName"]) || "").trim();
      const combinedName = [firstName, middleName, surName].filter(Boolean).join(" ").trim();
      const pan = String(findDeepKey(data, ["PAN", "AssesseePAN"]) || "").trim().toUpperCase();
      const ay = String(findDeepKey(data, ["AssessmentYear", "AY"]) || "2026").trim();
      const itrForm = String(findDeepKey(data, ["FormName", "ITRForm"]) || "ITR").trim().toUpperCase();
      const father = String(findDeepKey(data, ["FatherName", "SigningPerson"]) || "").trim();
      const gti = Number(findDeepKey(data, ["GrossTotIncome", "GrossTotalIncome"]) || 0) || 0;
      const ded = Number(findDeepKey(data, ["TotalChapVIADeductions", "TotalDeductions"]) || 0) || 0;
      const tax = Number(findDeepKey(data, ["TotalTaxPayable", "NetTaxLiability", "BalTaxPayable"]) || 0) || 0;
      if (!pan && !combinedName) return null;
      return {
        name: combinedName || "Imported Assessee",
        pan,
        signingPerson: father,
        ay,
        itrForm,
        grossTotalIncome: gti,
        totalDeductions: ded,
        taxPayable: tax,
        format: "JSON",
      };
    } catch {
      return null;
    }
  }

  if (trimmed.startsWith("<")) {
    const fn = xmlTagValue(trimmed, ["FirstName"]);
    const sn = xmlTagValue(trimmed, ["SurNameOrOrgName", "AssesseeName"]);
    const pan = xmlTagValue(trimmed, ["PAN", "AssesseePAN"]).toUpperCase();
    const ay = xmlTagValue(trimmed, ["AssessmentYear"]) || "2026";
    const itrForm = (xmlTagValue(trimmed, ["FormName"]) || "ITR").toUpperCase();
    const father = xmlTagValue(trimmed, ["FatherName"]);
    const gti = Number(xmlTagValue(trimmed, ["GrossTotIncome", "GrossTotalIncome"]) || 0) || 0;
    const ded = Number(xmlTagValue(trimmed, ["TotalChapVIADeductions"]) || 0) || 0;
    const tax = Number(xmlTagValue(trimmed, ["TotalTaxPayable", "NetTaxLiability"]) || 0) || 0;
    const name = [fn, sn].filter(Boolean).join(" ").trim();
    if (!pan && !name) return null;
    return {
      name: name || "Imported Assessee",
      pan,
      signingPerson: father,
      ay,
      itrForm,
      grossTotalIncome: gti,
      totalDeductions: ded,
      taxPayable: tax,
      format: "XML",
    };
  }

  return null;
}

export const READY_RECKONER_DATA = {
  newRegimeSlabs: [
    ["Up to ₹4,00,000", "Nil"],
    ["₹4,00,001 – ₹8,00,000", "5%"],
    ["₹8,00,001 – ₹12,00,000", "10%"],
    ["₹12,00,001 – ₹16,00,000", "15%"],
    ["₹16,00,001 – ₹20,00,000", "20%"],
    ["₹20,00,001 – ₹24,00,000", "25%"],
    ["Above ₹24,00,000", "30%"],
  ],
  oldRegimeSlabs: [
    ["Up to ₹2,50,000", "Nil"],
    ["₹2,50,001 – ₹5,00,000", "5%"],
    ["₹5,00,001 – ₹10,00,000", "20%"],
    ["Above ₹10,00,000", "30%"],
  ],
  highlights: [
    ["Standard Deduction (Salaried)", "₹75,000 (New) / ₹50,000 (Old)"],
    ["Sec 87A Rebate", "New: up to ₹12L income (max ₹60,000) | Old: up to ₹5L (max ₹12,500)"],
    ["Surcharge (Individuals)", "10% (>₹50L) • 15% (>₹1Cr) • 25% (>₹2Cr; cap 25% in New Regime)"],
    ["Equity STCG (111A) / LTCG (112A)", "20% STCG | 12.5% LTCG above ₹1.25L"],
    ["Key TDS Rates", "194C: 1%/2% • 194J: 2%/10% • 194H: 2% • 194I: 2%/10% • 194Q: 0.1%"],
    ["Health & Education Cess", "4% on Income Tax + Surcharge"],
  ],
  note: "FY 2025-26 / AY 2026-27 quick reference (verify Finance Act amendments before filing).",
};

export const IT_ACT_1961_VS_2025_COMPARISON: Array<{ topic: string; act1961: string; act2025Note: string }> = [
  { topic: "Income Period Terminology", act1961: "Previous Year (PY) & Assessment Year (AY)", act2025Note: "Unified single term: Tax Year (e.g., Tax Year 2026-27)" },
  { topic: "Residential Status", act1961: "Sec 6", act2025Note: "Consolidated Residency rules (182 / 120 / 60-day tests retained)" },
  { topic: "Salary & Standard Deduction", act1961: "Sec 15–17 (16(ia))", act2025Note: "Salary chapter modernized; ₹75,000 std deduction under default regime" },
  { topic: "Income from House Property", act1961: "Sec 22–27", act2025Note: "Re-numbered under House Property part with simplified tabular rules" },
  { topic: "Business / Profession (PGBP)", act1961: "Sec 28–44DB", act2025Note: "Presumptive & allowable deductions simplified in tabular clauses" },
  { topic: "Tax Audit Requirement", act1961: "Sec 44AB", act2025Note: "Retained ₹1Cr/₹10Cr (95% digital) & ₹50L/₹75L profession thresholds" },
  { topic: "MSME Delayed Payment Rule", act1961: "Sec 43B(h)", act2025Note: "Allowability strictly on actual payment within MSMED Sec 15 timeline" },
  { topic: "Capital Gains", act1961: "Sec 45–55A (111A / 112A)", act2025Note: "Holding period & 12.5% LTCG / 20% STCG structure retained" },
  { topic: "Deductions (Ch. VI-A)", act1961: "Sec 80C – 80U", act2025Note: "Grouped into consolidated Deduction Schedule (applicable in Old Regime)" },
  { topic: "Return of Income", act1961: "Sec 139(1) / 139(4) / 139(5) / 139(8A)", act2025Note: "Original, Belated, Revised & Updated Return (ITR-U) preserved" },
  { topic: "TDS / TCS Compliance", act1961: "Sec 192–206C", act2025Note: "Consolidated TDS/TCS rate tables replacing fragmented lettered sections" },
  { topic: "Assessment / E-Proceeding", act1961: "Sec 143(1) / 143(2) / 148", act2025Note: "Faceless & DIN-validated electronic proceedings retained" },
];
