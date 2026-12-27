/**
 * Stateless Indian Income Tax TDS / TCS Working Engine:
 * - Updated Income Tax Act Rates (Finance Act 2024 & 2025 amendments, AY 2026-27 / AY 2027-28)
 * - Section 194C 1% vs 2% PAN 4th-char detection & Sec 206AA missing-PAN 20% escalation
 * - Sec 201(1A) Interest (1% / 1.5% per month or part thereof) & Sec 234E Late Fee (Rs 200/day)
 * - ITNS Challan 281 Payment Guidance (0020 vs 0021, Minor Head 200/400, Nature Code)
 * - OLTAS / Protean .csi Challan Status Inquiry Parser & Reconciliation
 * - NSDL/Protean FVU Input (.txt ^-delimited) & Pre-filled RPU Excel/CSV Sheets (26Q/24Q/27Q/27EQ)
 * Pure stateless processing — persists zero taxpayer data.
 */

import { csvSafeCell } from "./csv-safe";
import { extractPanFromGstin, resolvePanFromInputs } from "./gstin-utils";

function fvuField(v: unknown): string {
  return String(v ?? "").replace(/[\^\r\n]+/g, " ").trim();
}

export type TdsFormType = "26Q" | "24Q" | "27Q" | "27EQ";
export type TdsQuarter = "Q1" | "Q2" | "Q3" | "Q4";

export const TDS_ACT_KNOWLEDGE_META = {
  version: "ITA-2025.1",
  effectiveFrom: "2026-04-01",
  taxYearLabel: "Tax Year 2026-27 (Income-tax Act, 2025 w.e.f. 01-Apr-2026; 1961 Act up to 31-Mar-2026)",
  formMappingNote:
    "Transactions on/after 01-Apr-2026 map to Income-tax Act, 2025 Sec 393 (Resident TDS), Sec 394 (TCS), Sec 397(2) (No-PAN 20%), Sec 399 (Interest 1%/1.5% pm), & Sec 427 (Fee ₹200/day). Form 26Q maps to new Form 140 context for Tax Year 2026-27 while exporting Protean RPU/FVU compatible files.",
};

export interface TdsSectionRule {
  sectionCode: string;
  ita2025Section: string;
  nsdlChallanCode: string;
  formType: TdsFormType;
  title: string;
  individualRatePct: number;
  companyOtherRatePct: number;
  legacyRatePctBeforeOct2024?: number;
  thresholdSingleInr: number;
  thresholdAnnualInr: number;
  missingPanRatePct: number;
  lawNote: string;
}

export const TDS_SECTION_RULES: TdsSectionRule[] = [
  {
    sectionCode: "194C",
    ita2025Section: "Sec 393(1) Sl. 6(i)",
    nsdlChallanCode: "94C",
    formType: "26Q",
    title: "Contractors, Sub-Contractors, GTA Freight & Job Work",
    individualRatePct: 1,
    companyOtherRatePct: 2,
    thresholdSingleInr: 30000,
    thresholdAnnualInr: 100000,
    missingPanRatePct: 20,
    lawNote: "ITA 2025 Sec 393(1) Sl. 6(i) [1961: 194C]: 1% if PAN 4th char 'P'/'H'; 2% for Company/Firm. Exempt for GTA u/s 194C(6) declaration.",
  },
  {
    sectionCode: "194J(a)",
    ita2025Section: "Sec 393(1) Sl. 6(iii)",
    nsdlChallanCode: "94J",
    formType: "26Q",
    title: "Technical Services / Call Centre / Film Royalty",
    individualRatePct: 2,
    companyOtherRatePct: 2,
    thresholdSingleInr: 0,
    thresholdAnnualInr: 50000,
    missingPanRatePct: 20,
    lawNote: "ITA 2025 Sec 393(1) Sl. 6(iii) [1961: 194J(a)]: 2% rate; ₹50,000 annual threshold.",
  },
  {
    sectionCode: "194J(b)",
    ita2025Section: "Sec 393(1) Sl. 6(iii)",
    nsdlChallanCode: "94J",
    formType: "26Q",
    title: "Professional / Audit / Legal / Medical / Director Fees",
    individualRatePct: 10,
    companyOtherRatePct: 10,
    thresholdSingleInr: 0,
    thresholdAnnualInr: 50000,
    missingPanRatePct: 20,
    lawNote: "ITA 2025 Sec 393(1) Sl. 6(iii) [1961: 194J(b)]: 10% rate; ₹50,000/yr threshold (₹0 for Director fees).",
  },
  {
    sectionCode: "194I(a)",
    ita2025Section: "Sec 393(1) Sl. 2(ii)",
    nsdlChallanCode: "94I",
    formType: "26Q",
    title: "Rent — Plant, Machinery or Equipment",
    individualRatePct: 2,
    companyOtherRatePct: 2,
    thresholdSingleInr: 50000,
    thresholdAnnualInr: 600000,
    missingPanRatePct: 20,
    lawNote: "ITA 2025 Sec 393(1) Sl. 2(ii) [1961: 194I(a)]: 2% when rent > ₹50,000/month or part thereof (w.e.f. 01-Apr-2025).",
  },
  {
    sectionCode: "194I(b)",
    ita2025Section: "Sec 393(1) Sl. 2(ii)",
    nsdlChallanCode: "94I",
    formType: "26Q",
    title: "Rent — Land, Building or Furniture",
    individualRatePct: 10,
    companyOtherRatePct: 10,
    thresholdSingleInr: 50000,
    thresholdAnnualInr: 600000,
    missingPanRatePct: 20,
    lawNote: "ITA 2025 Sec 393(1) Sl. 2(ii) [1961: 194I(b)]: 10% when building/godown rent > ₹50,000/month or part thereof (w.e.f. 01-Apr-2025).",
  },
  {
    sectionCode: "194H",
    ita2025Section: "Sec 393(1) Sl. 1(ii)",
    nsdlChallanCode: "94H",
    formType: "26Q",
    title: "Commission or Brokerage",
    individualRatePct: 2,
    companyOtherRatePct: 2,
    legacyRatePctBeforeOct2024: 5,
    thresholdSingleInr: 0,
    thresholdAnnualInr: 20000,
    missingPanRatePct: 20,
    lawNote: "ITA 2025 Sec 393(1) Sl. 1(ii) [1961: 194H]: 2% w.e.f. 01-Oct-2024; ₹20,000 annual threshold.",
  },
  {
    sectionCode: "194A",
    ita2025Section: "Sec 393(1) Sl. 5",
    nsdlChallanCode: "94A",
    formType: "26Q",
    title: "Interest Other Than Securities (Loans / Unsecured)",
    individualRatePct: 10,
    companyOtherRatePct: 10,
    thresholdSingleInr: 0,
    thresholdAnnualInr: 10000,
    missingPanRatePct: 20,
    lawNote: "ITA 2025 Sec 393(1) [1961: 194A]: 10% > ₹10,000 (Others) or ₹50k/₹1L (Banks/Sr. Citizens).",
  },
  {
    sectionCode: "194Q",
    ita2025Section: "Sec 393(1) Goods",
    nsdlChallanCode: "94Q",
    formType: "26Q",
    title: "Purchase of Goods > ₹50 Lakhs",
    individualRatePct: 0.1,
    companyOtherRatePct: 0.1,
    thresholdSingleInr: 0,
    thresholdAnnualInr: 5000000,
    missingPanRatePct: 5,
    lawNote: "ITA 2025 Sec 393(1) [1961: 194Q]: 0.1% on purchases > ₹50,00,000 per seller per Tax Year (No-PAN 5% u/s 397(2)).",
  },
  {
    sectionCode: "194T",
    ita2025Section: "Sec 393(1) Partner",
    nsdlChallanCode: "94T",
    formType: "26Q",
    title: "Partner Salary, Remuneration, Commission or Interest",
    individualRatePct: 10,
    companyOtherRatePct: 10,
    thresholdSingleInr: 0,
    thresholdAnnualInr: 20000,
    missingPanRatePct: 20,
    lawNote: "ITA 2025 Sec 393(1) [1961: 194T]: 10% on firm payments to partners > ₹20,000 per year.",
  },
  {
    sectionCode: "194O",
    ita2025Section: "Sec 393(1) E-Com",
    nsdlChallanCode: "94O",
    formType: "26Q",
    title: "E-Commerce Operator Payments to Participants",
    individualRatePct: 0.1,
    companyOtherRatePct: 0.1,
    legacyRatePctBeforeOct2024: 1,
    thresholdSingleInr: 0,
    thresholdAnnualInr: 500000,
    missingPanRatePct: 5,
    lawNote: "ITA 2025 Sec 393(1) [1961: 194O]: 0.1% w.e.f. 01-Oct-2024.",
  },
  {
    sectionCode: "194DA",
    ita2025Section: "Sec 393(1) Insur.",
    nsdlChallanCode: "94D",
    formType: "26Q",
    title: "Payment in respect of Life Insurance Policy",
    individualRatePct: 2,
    companyOtherRatePct: 2,
    legacyRatePctBeforeOct2024: 5,
    thresholdSingleInr: 0,
    thresholdAnnualInr: 100000,
    missingPanRatePct: 20,
    lawNote: "ITA 2025 Sec 393(1) [1961: 194DA]: 2% w.e.f. 01-Oct-2024.",
  },
  {
    sectionCode: "194M",
    ita2025Section: "Sec 393(1) Ind/HUF",
    nsdlChallanCode: "94M",
    formType: "26Q",
    title: "Contractor / Prof Fees by Non-Audit Ind/HUF > ₹50L",
    individualRatePct: 2,
    companyOtherRatePct: 2,
    legacyRatePctBeforeOct2024: 5,
    thresholdSingleInr: 0,
    thresholdAnnualInr: 5000000,
    missingPanRatePct: 20,
    lawNote: "ITA 2025 Sec 393(1) [1961: 194M]: 2% w.e.f. 01-Oct-2024.",
  },
  {
    sectionCode: "192",
    ita2025Section: "Sec 392",
    nsdlChallanCode: "92B",
    formType: "24Q",
    title: "Salary TDS (Form 24Q — Slab Rate / New Regime Default)",
    individualRatePct: 0,
    companyOtherRatePct: 0,
    thresholdSingleInr: 0,
    thresholdAnnualInr: 400000,
    missingPanRatePct: 20,
    lawNote: "ITA 2025 Sec 392 [1961: 192]: New Regime default slab ₹4L exemption + Sec 87A rebate up to ₹12,00,000 taxable income.",
  },
  {
    sectionCode: "195",
    ita2025Section: "Sec 393(2)",
    nsdlChallanCode: "195",
    formType: "27Q",
    title: "Non-Resident / Foreign Remittance (Form 27Q)",
    individualRatePct: 20,
    companyOtherRatePct: 20,
    thresholdSingleInr: 0,
    thresholdAnnualInr: 0,
    missingPanRatePct: 20,
    lawNote: "ITA 2025 Sec 393(2) [1961: 195]: No threshold; Finance Act rate + Surcharge + 4% Cess OR DTAA w/ Form 10F & TRC.",
  },
  {
    sectionCode: "206C(1)",
    ita2025Section: "Sec 394",
    nsdlChallanCode: "6CA",
    formType: "27EQ",
    title: "TCS on Scrap / Minerals / Specified Goods (Form 27EQ)",
    individualRatePct: 2,
    companyOtherRatePct: 2,
    thresholdSingleInr: 0,
    thresholdAnnualInr: 0,
    missingPanRatePct: 5,
    lawNote: "ITA 2025 Sec 394 [1961: 206C(1)]: Scrap 2% w.e.f. 01-Apr-2026 (was 1%); Sec 206C(1H) omitted w.e.f. 01-Apr-2025.",
  },
];

export interface TdsWorkingInputRow {
  id: string;
  deducteeName: string;
  pan: string;
  sectionCode: string;
  paymentDate: string; // YYYY-MM-DD
  deductionDate: string; // YYYY-MM-DD
  grossAmount: number;
  deductedTds: number;
  depositDate?: string; // YYYY-MM-DD
  bsrCode?: string;
  challanNo?: string;
  minorHead?: "200" | "400";
  remarks?: string;
}

export interface EvaluatedTdsRow extends TdsWorkingInputRow {
  deducteeType: "COMPANY" | "IND_HUF" | "OTHER" | "INVALID_PAN";
  deducteeRpuCode: "01" | "02";
  panValid: boolean;
  resolvedSection: string;
  ita2025Section: string;
  nsdlSectionCode: string;
  statutoryRatePct: number;
  appliedRatePct: number;
  expectedTds: number;
  shortDeduction: number;
  dueDepositDate: string;
  lateDeductionMonths: number;
  lateDepositMonths: number;
  interest201_1A: number;
  monthKey: string; // YYYY-MM
  warnings: string[];
  status: "OK" | "SHORT_OR_MISSING_TDS" | "PAN_206AA_20PCT" | "INTEREST_DUE";
}

export interface ChallanGuidanceGroup {
  groupKey: string;
  monthKey: string;
  monthLabel: string;
  nsdlSectionCode: string;
  sectionLabel: string;
  minorHead: "200" | "400";
  majorHead: "0020" | "0021";
  dueDate: string;
  deducteeCount: number;
  grossTotal: number;
  tdsTaxAmount: number;
  interestAmount: number;
  lateFee234E: number;
  totalChallanPayable: number;
  matchedCsiAmount: number;
  csiStatus: "MATCHED" | "PARTIAL" | "UNPAID_OR_NO_CSI";
  bsrCode: string;
  challanDate: string;
  challanSerialNo: string;
  stepByStepGuide: string[];
}

export interface ParsedCsiChallan {
  bsrCode: string;
  depositDate: string; // DD/MM/YYYY
  depositDateIso: string; // YYYY-MM-DD
  challanSerialNo: string;
  sectionCode: string;
  minorHead: "200" | "400";
  taxAmount: number;
  surcharge: number;
  cess: number;
  interest: number;
  fee: number;
  totalAmount: number;
  rawLine: string;
}

export interface ParsedCsiSummary {
  fileName: string;
  format: "DELIMITED_OLTAS" | "SIGNED_OPAQUE_CSI";
  challans: ParsedCsiChallan[];
  totalDeposited: number;
  notes: string[];
}

export interface TdsEvaluationResult {
  deductor: {
    tan: string;
    pan: string;
    name: string;
    category: "COMPANY" | "NON_COMPANY";
    financialYear: string;
    quarter: TdsQuarter;
    formType: TdsFormType;
    address: string;
    stateName: string;
    pincode: string;
    responsibleName: string;
    responsibleDesignation: string;
    email: string;
  };
  rows: EvaluatedTdsRow[];
  challanGuidance: ChallanGuidanceGroup[];
  csiSummary: ParsedCsiSummary | null;
  summary: {
    rowCount: number;
    totalGross: number;
    totalDeductedTds: number;
    totalExpectedTds: number;
    totalShortDeduction: number;
    totalInterest201_1A: number;
    totalFee234E: number;
    totalChallanPayable: number;
    totalCsiDeposited: number;
    netBalanceDue: number;
    missingPanRows: number;
    shortTdsRows: number;
  };
  fvuInputText: string;
  fvuFileName: string;
  rpuChallanCsv: string;
  rpuDeducteeCsv: string;
}

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

export function normalizePan(raw: string): string {
  const clean = String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  if (/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(clean)) return clean;
  const fromGstin = extractPanFromGstin(clean);
  if (fromGstin) return fromGstin;
  return clean.slice(0, 10);
}

export function isValidPan(pan: string): boolean {
  return /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(normalizePan(pan));
}

export function classifyPanEntity(rawPan: string): {
  valid: boolean;
  entity: EvaluatedTdsRow["deducteeType"];
  rpuCode: "01" | "02";
} {
  const pan = normalizePan(rawPan);
  if (!isValidPan(pan)) return { valid: false, entity: "INVALID_PAN", rpuCode: "02" };
  const ch4 = pan[3];
  if (ch4 === "C") return { valid: true, entity: "COMPANY", rpuCode: "01" };
  if (ch4 === "P" || ch4 === "H") return { valid: true, entity: "IND_HUF", rpuCode: "02" };
  return { valid: true, entity: "OTHER", rpuCode: "02" };
}

export function findTdsSectionRule(rawSec: string): TdsSectionRule {
  const s = String(rawSec || "194C").trim().toUpperCase();
  if (/194J\s*\(?\s*A|94JA|TECH/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "194J(a)")!;
  if (/194J|94J|PROF|AUDIT|LEGAL/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "194J(b)")!;
  if (/194I\s*\(?\s*A|PLANT|MACH/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "194I(a)")!;
  if (/194I|94I|RENT|BLDG|LAND/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "194I(b)")!;
  if (/194H|94H|COMM|BROK/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "194H")!;
  if (/194A|94A|INT/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "194A")!;
  if (/194Q|94Q|GOODS/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "194Q")!;
  if (/194T|94T|PARTNER/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "194T")!;
  if (/194O|94O|ECOM/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "194O")!;
  if (/194DA|94D/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "194DA")!;
  if (/194M|94M/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "194M")!;
  if (/192|SAL/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "192")!;
  if (/195|NRI/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "195")!;
  if (/206C|6CA|TCS|SCRAP/i.test(s)) return TDS_SECTION_RULES.find((r) => r.sectionCode === "206C(1)")!;
  return TDS_SECTION_RULES.find((r) => r.sectionCode === "194C")!;
}

function isValidUtcIso(y: number, m: number, d: number): boolean {
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function normalizeDateIso(
  raw?: string | number | null,
  fallbackIso?: string
): string {
  const resolveFallback = () =>
    fallbackIso !== undefined
      ? fallbackIso
      : new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
  const s = String(raw ?? "").trim();
  if (!s) return resolveFallback();
  const isoM = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoM) {
    const yr = Number(isoM[1]);
    const mo = Number(isoM[2]);
    const dy = Number(isoM[3]);
    if (isValidUtcIso(yr, mo, dy)) return `${isoM[1]}-${isoM[2]}-${isoM[3]}`;
    return resolveFallback();
  }
  const dmy = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/);
  if (dmy) {
    let dNum = Number(dmy[1]);
    let mNum = Number(dmy[2]);
    if (mNum > 12 && dNum >= 1 && dNum <= 12) {
      const tmp = dNum;
      dNum = mNum;
      mNum = tmp;
    }
    const yyyy = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    if (isValidUtcIso(Number(yyyy), mNum, dNum)) {
      const dd = String(dNum).padStart(2, "0");
      const mm = String(mNum).padStart(2, "0");
      return `${yyyy}-${mm}-${dd}`;
    }
    return resolveFallback();
  }
  const ddmmyyyy = s.match(/^(\d{2})(\d{2})(20\d{2})$/);
  if (ddmmyyyy) {
    const dNum = Number(ddmmyyyy[1]);
    const mNum = Number(ddmmyyyy[2]);
    const yNum = Number(ddmmyyyy[3]);
    if (isValidUtcIso(yNum, mNum, dNum)) {
      return `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}`;
    }
    return resolveFallback();
  }
  // Excel serial number (1900 epoch)
  if (/^\d{5}(?:\.\d+)?$/.test(s)) {
    const serial = Math.floor(Number(s));
    if (serial > 0 && serial < 100000) {
      const epoch = new Date(Date.UTC(1899, 11, 30));
      epoch.setUTCDate(epoch.getUTCDate() + serial);
      return epoch.toISOString().slice(0, 10);
    }
  }
  return resolveFallback();
}

function toDmySlash(iso: string): string {
  if (!iso) return "";
  const m = normalizeDateIso(iso, "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

/** Due date for Challan 281 deposit: 7th of next month (30th April for March deductions). */
export function computeChallanDueDateIso(deductionDateIso: string): string {
  const iso = normalizeDateIso(deductionDateIso, "");
  if (!iso) return "";
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  if (m === 3) return `${y}-04-30`;
  const nextM = m === 12 ? 1 : m + 1;
  const nextY = m === 12 ? y + 1 : y;
  return `${nextY}-${String(nextM).padStart(2, "0")}-07`;
}

/** Calendar month-or-part count under Income Tax Rule 119A for Sec 201(1A). */
export function countRule119AMonths(fromIso: string, toIso: string): number {
  const a = normalizeDateIso(fromIso);
  const b = normalizeDateIso(toIso);
  if (b <= a) return 0;
  const ay = Number(a.slice(0, 4)), am = Number(a.slice(5, 7)), ad = Number(a.slice(8, 10));
  const by = Number(b.slice(0, 4)), bm = Number(b.slice(5, 7)), bd = Number(b.slice(8, 10));
  const months = (by - ay) * 12 + (bm - am) + (bd >= ad ? 1 : 0);
  return Math.max(1, months);
}

function formatMonthLabel(monthKey: string): string {
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const m = Number(monthKey.slice(5, 7));
  return `${names[Math.max(0, Math.min(11, m - 1))]} ${monthKey.slice(0, 4)}`;
}

function parseCsvGrid(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && (ch === "," || ch === "\t")) {
      row.push(cell.trim());
      cell = "";
    } else if (!inQuotes && (ch === "\n" || ch === "\r")) {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell.trim());
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== "")) rows.push(row);
  return rows;
}

export function parseTabularRowsToTdsInputs(grid: string[][]): TdsWorkingInputRow[] {
  if (!grid || grid.length === 0) return [];
  const hdrIdx = grid.findIndex((r) =>
    r.some((c) => /pan|gstin|\bgst\b|deductee|party|vendor|section|gross|tds|amount/i.test(c))
  );
  if (hdrIdx < 0) return [];
  const hdr = grid[hdrIdx].map((h) => h.toLowerCase().trim());
  const findCol = (re: RegExp) => hdr.findIndex((h) => re.test(h));

  const nameCol = findCol(/deductee\s*name|party\s*name|trade\s*name|legal\s*name|vendor|payee|employee|name/);
  const panCol = findCol(/\bpan\b|pan\s*no/);
  const gstCol = findCol(/gstin|gst\s*no|gst\s*id|\bgst\b/);
  const secCol = findCol(/section|sec\b|nature/);
  const payDtCol = findCol(/pay.*date|credit.*date|bill.*date|invoice.*date|date/);
  const dedDtCol = findCol(/deduct.*date|tds.*date/);
  const grossCol = findCol(/gross|taxable|invoice\s*val|total\s*val|amount\s*paid|base\s*amt|bill\s*amt|payment\s*amt/);
  const tdsCol = findCol(/tds\s*amt|tds\s*deducted|tax\s*deducted|\btds\b/);
  const depDtCol = findCol(/deposit.*date|challan.*date/);
  const bsrCol = findCol(/bsr/);
  const chNoCol = findCol(/challan\s*(no|serial)|cin/);
  const remCol = findCol(/remark|narr|desc/);

  const out: TdsWorkingInputRow[] = [];
  for (let i = hdrIdx + 1; i < grid.length; i++) {
    const r = grid[i];
    const name = String(nameCol >= 0 ? r[nameCol] || "" : r[0] || "").trim();
    const rawPanCell = panCol >= 0 ? r[panCol] || "" : "";
    const rawGstCell = gstCol >= 0 ? r[gstCol] || "" : "";
    let pan = resolvePanFromInputs(rawPanCell, rawGstCell);
    if (!isValidPan(pan)) {
      for (const cell of r) {
        const extracted = extractPanFromGstin(cell);
        if (extracted) {
          pan = extracted;
          break;
        }
      }
    }
    const gross = Number(String(grossCol >= 0 ? r[grossCol] || "0" : "0").replace(/[^0-9.\-]/g, "")) || 0;
    const tds = Number(String(tdsCol >= 0 ? r[tdsCol] || "0" : "0").replace(/[^0-9.\-]/g, "")) || 0;
    if (!name && !pan && !rawGstCell && gross <= 0) continue;
    if (/^total\b/i.test(name)) continue;

    const payDate = normalizeDateIso(payDtCol >= 0 ? r[payDtCol] : "");
    const dedDate = normalizeDateIso(dedDtCol >= 0 && r[dedDtCol] ? r[dedDtCol] : payDate);
    out.push({
      id: `tds_${i}_${Math.random().toString(36).slice(2, 6)}`,
      deducteeName: name || (pan ? `Party (${pan})` : `Row ${i}`),
      pan,
      sectionCode: findTdsSectionRule(secCol >= 0 ? r[secCol] : "194C").sectionCode,
      paymentDate: payDate,
      deductionDate: dedDate,
      grossAmount: gross,
      deductedTds: tds,
      depositDate: depDtCol >= 0 && r[depDtCol] ? normalizeDateIso(r[depDtCol]) : undefined,
      bsrCode: bsrCol >= 0 ? String(r[bsrCol] || "").replace(/\D/g, "").slice(0, 7) : undefined,
      challanNo: chNoCol >= 0 ? String(r[chNoCol] || "").replace(/\D/g, "").slice(0, 5) : undefined,
      remarks: remCol >= 0 ? String(r[remCol] || "").trim() : undefined,
    });
  }
  return out;
}

export async function parseTdsWorkingFileBuffer(
  buffer: Buffer,
  fileName: string
): Promise<TdsWorkingInputRow[]> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm")) {
    const { readXlsxWorkbookFromBuffer } = await import("./xlsx-reader");
    const sheets = readXlsxWorkbookFromBuffer(buffer, 1000);
    for (const sh of sheets) {
      const parsed = parseTabularRowsToTdsInputs(sh.rows);
      if (parsed.length > 0) return parsed;
    }
    return [];
  }
  const grid = parseCsvGrid(buffer.toString("utf8"));
  return parseTabularRowsToTdsInputs(grid);
}

/**
 * Parses TIN-NSDL / Protean OLTAS .CSI file or delimited challan text.
 * Supports delimited OLTAS lines (`^`, `|`, `,`) as well as signed Protean encrypted `.csi` files.
 */
export function parseCsiFileText(rawText: string, fileName = "challan.csi"): ParsedCsiSummary {
  const lines = (rawText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const challans: ParsedCsiChallan[] = [];

  for (const l of lines) {
    const sep = l.includes("^") ? "^" : l.includes("|") ? "|" : l.includes(",") ? "," : "";
    if (!sep) continue;
    const parts = l.split(sep).map((x) => x.trim());
    // Look for a 7-digit BSR code and 5-digit challan serial in the tokens
    const bsrIdx = parts.findIndex((p) => /^\d{7}$/.test(p));
    const dateIdx = parts.findIndex(
      (p) => /^\d{2}[\/\-]\d{2}[\/\-]20\d{2}$/.test(p) || /^\d{8}$/.test(p)
    );
    const exact5Idx = parts.findIndex((p, idx) => idx !== bsrIdx && idx < parts.length - 1 && /^\d{5}$/.test(p));
    const serialIdx = exact5Idx >= 0
      ? exact5Idx
      : parts.findIndex((p, idx) => idx !== bsrIdx && idx < parts.length - 1 && /^\d{4,6}$/.test(p));
    const nums = parts
      .map((p) => (/^\d+(?:\.\d{1,2})?$/.test(p) ? Number(p) : NaN))
      .filter((n) => Number.isFinite(n));

    if (bsrIdx >= 0 && (dateIdx >= 0 || nums.length >= 2)) {
      const iso = dateIdx >= 0 ? normalizeDateIso(parts[dateIdx]) : new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
      const bsrCode = parts[bsrIdx];
      const challanSerialNo = serialIdx >= 0 ? parts[serialIdx].padStart(5, "0").slice(-5) : "00001";
      const amtNums = parts
        .slice(Math.max(bsrIdx, dateIdx, serialIdx) + 1)
        .filter((p) => /^\d+(?:\.\d{1,2})?$/.test(p) && Number(p) > 0)
        .map(Number);
      const totalAmount = amtNums.length > 0 ? amtNums[amtNums.length - 1] : 0;
      const taxAmount = amtNums.length >= 2 ? amtNums[0] : totalAmount;
      const secMatch = parts.find((p) => /^(92[AB]|94[A-Z]|195|6CA)$/i.test(p)) || "94C";
      const minorHead: "200" | "400" = parts.includes("400") ? "400" : "200";
      if (totalAmount > 0) {
        challans.push({
          bsrCode,
          depositDate: toDmySlash(iso),
          depositDateIso: iso,
          challanSerialNo,
          sectionCode: secMatch.toUpperCase(),
          minorHead,
          taxAmount,
          surcharge: 0,
          cess: 0,
          interest: 0,
          fee: 0,
          totalAmount,
          rawLine: l,
        });
      }
    }
  }

  if (challans.length > 0) {
    return {
      fileName,
      format: "DELIMITED_OLTAS",
      challans,
      totalDeposited: round2(challans.reduce((s, c) => s + c.totalAmount, 0)),
      notes: [`Extracted ${challans.length} OLTAS Challan record(s) from ${fileName}.`],
    };
  }

  return {
    fileName,
    format: "SIGNED_OPAQUE_CSI",
    challans: [],
    totalDeposited: 0,
    notes: [
      `${fileName} (${Buffer.byteLength(rawText || "", "utf8")} bytes) uses Protean encrypted OLTAS hash format. Verify or enter the BSR Code, Date of Deposit & Challan Serial No. alongside it for RPU/FVU matching.`,
    ],
  };
}

export function generateSampleTdsCsv(): string {
  const esc = (v: string | number) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const hdr = [
    "Deductee Name",
    "PAN",
    "Section",
    "Payment Date",
    "Deduction Date",
    "Gross Amount",
    "TDS Deducted",
    "BSR Code",
    "Challan Date",
    "Challan No",
    "Remarks",
  ];
  const sampleRows = [
    ["DEMO LOGISTICS PVT LTD", "AAACA0001A", "194C", "2026-12-10", "2026-12-10", 85000, 1700, "0510001", "2027-01-05", "00142", "Freight & Container Transport"],
    ["DEMO CA ASSOCIATES", "AAACA0002B", "194J(b)", "2026-12-15", "2026-12-15", 60000, 6000, "0510001", "2027-01-05", "00142", "Statutory Audit Fees"],
    ["DEMO WAREHOUSE LLP", "AAACA0003C", "194I(b)", "2026-12-05", "2026-12-05", 75000, 7500, "", "", "", "Warehouse Rent (>Rs 50k/mo)"],
    ["DEMO AGENT (NO PAN)", "", "194H", "2026-12-18", "2026-12-18", 25000, 500, "", "", "", "No PAN - triggers Sec 206AA 20% check"],
  ];
  return [hdr.map(esc).join(","), ...sampleRows.map((r) => r.map(esc).join(","))].join("\n") + "\n";
}

function getQuarterDueDateIso(fyStartYear: number, quarter: TdsQuarter): string {
  switch (quarter) {
    case "Q1":
      return `${fyStartYear}-07-31`;
    case "Q2":
      return `${fyStartYear}-10-31`;
    case "Q3":
      return `${fyStartYear + 1}-01-31`;
    case "Q4":
      return `${fyStartYear + 1}-05-31`;
  }
}

export function evaluateTdsWorkingWorkspace(input: {
  deductor: Partial<TdsEvaluationResult["deductor"]>;
  rows: TdsWorkingInputRow[];
  csiSummary?: ParsedCsiSummary | null;
  asOfDate?: string;
}): TdsEvaluationResult {
  const needsClock = input.asOfDate === undefined || !input.deductor.quarter || !input.deductor.financialYear;
  const nowDefaults = needsClock
    ? (() => {
        const now = new Date(Date.now() + 5.5 * 3600 * 1000);
        const curFyStart = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
        const m = now.getUTCMonth();
        const q: TdsQuarter = m >= 3 && m <= 5 ? "Q1" : m >= 6 && m <= 8 ? "Q2" : m >= 9 && m <= 11 ? "Q3" : "Q4";
        return {
          todayIso: now.toISOString().slice(0, 10),
          curFyStart,
          defaultFy: `${curFyStart}-${String(curFyStart + 1).slice(-2)}`,
          defaultQuarter: q,
        };
      })()
    : { todayIso: "", curFyStart: Number((input.deductor.financialYear || "2026-27").slice(0, 4)) || 2026, defaultFy: "2026-27", defaultQuarter: "Q3" as TdsQuarter };
  const asOfIso = input.asOfDate === "" ? "" : normalizeDateIso(input.asOfDate || nowDefaults.todayIso, nowDefaults.todayIso);
  const formType: TdsFormType = input.deductor.formType || "26Q";
  const quarter: TdsQuarter = input.deductor.quarter || nowDefaults.defaultQuarter;
  const fy = (input.deductor.financialYear || nowDefaults.defaultFy).trim();
  const fyStart = Number(fy.slice(0, 4)) || nowDefaults.curFyStart;
  const tan = (input.deductor.tan || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
  const pan = normalizePan(input.deductor.pan || "");
  const category = input.deductor.category || "COMPANY";
  const deductorObj: TdsEvaluationResult["deductor"] = {
    tan,
    pan,
    name: (input.deductor.name || "").trim(),
    category,
    financialYear: fy,
    quarter,
    formType,
    address: (input.deductor.address || "").trim(),
    stateName: (input.deductor.stateName || "").trim(),
    pincode: (input.deductor.pincode || "").replace(/\D/g, "").slice(0, 6),
    responsibleName: (input.deductor.responsibleName || "").trim(),
    responsibleDesignation: (input.deductor.responsibleDesignation || "").trim(),
    email: (input.deductor.email || "").trim(),
  };

  const csiChallans = input.csiSummary?.challans || [];
  const evaluatedRows: EvaluatedTdsRow[] = input.rows.map((row) => {
    const panClean = normalizePan(row.pan);
    const cls = classifyPanEntity(panClean);
    const rule = findTdsSectionRule(row.sectionCode);
    const payIso = normalizeDateIso(row.paymentDate, asOfIso);
    const dedIso = normalizeDateIso(row.deductionDate || payIso, payIso);
    const dueIso = dedIso ? computeChallanDueDateIso(dedIso) : "";

    let statutoryRatePct = cls.entity === "IND_HUF" ? rule.individualRatePct : rule.companyOtherRatePct;
    if (rule.legacyRatePctBeforeOct2024 && dedIso && dedIso < "2024-10-01") {
      statutoryRatePct = rule.legacyRatePctBeforeOct2024;
    }
    if (rule.sectionCode === "206C(1)" && dedIso && dedIso < "2026-04-01") {
      statutoryRatePct = 1;
    }
    if (!cls.valid && row.grossAmount > 0 && rule.sectionCode !== "192") {
      statutoryRatePct = Math.max(statutoryRatePct, rule.missingPanRatePct);
    }
    const expectedTds =
      rule.sectionCode === "192"
        ? round2(row.deductedTds)
        : round2((row.grossAmount * statutoryRatePct) / 100);
    const appliedRatePct = row.grossAmount > 0 ? round2((row.deductedTds * 100) / row.grossAmount) : statutoryRatePct;
    const shortDeduction = round2(Math.max(0, expectedTds - row.deductedTds));

    const depositRefIso = row.depositDate
      ? normalizeDateIso(row.depositDate, asOfIso)
      : dueIso && asOfIso > dueIso
        ? asOfIso
        : dueIso;
    const lateDeductionMonths =
      payIso && dedIso && dedIso > payIso && expectedTds > 0 ? countRule119AMonths(payIso, dedIso) : 0;
    const lateDepositMonths =
      dedIso && dueIso && depositRefIso > dueIso && row.deductedTds > 0 ? countRule119AMonths(dedIso, depositRefIso) : 0;

    const shortIntMonths = payIso && asOfIso && asOfIso > payIso ? countRule119AMonths(payIso, asOfIso) : 0;
    const interest1Pct =
      shortDeduction > 0
        ? round2(shortDeduction * 0.01 * shortIntMonths)
        : lateDeductionMonths > 0
          ? round2(expectedTds * 0.01 * lateDeductionMonths)
          : 0;
    const interest1_5Pct =
      lateDepositMonths > 0 ? round2(row.deductedTds * 0.015 * lateDepositMonths) : 0;
    const interest201_1A = round2(interest1Pct + interest1_5Pct);

    const warnings: string[] = [];
    const use2025Act = dedIso >= "2026-04-01";
    const noPanRef = use2025Act ? "ITA 2025 Sec 397(2) [1961: 206AA]" : "Sec 206AA";
    const intRef = use2025Act ? "ITA 2025 Sec 399 [1961: 201(1A)]" : "Sec 201(1A)";
    const secCitation = use2025Act ? `${rule.ita2025Section} [${rule.sectionCode}]` : rule.sectionCode;

    if (!cls.valid) warnings.push(`Invalid/Missing PAN: ${noPanRef} ${rule.missingPanRatePct}% applies.`);
    if (shortDeduction > 1) {
      warnings.push(
        `Short TDS ₹${shortDeduction.toFixed(2)} (${secCitation}): Law rate ${statutoryRatePct}% (Expected ₹${expectedTds.toFixed(2)}, Deducted ₹${row.deductedTds.toFixed(2)}).`
      );
    }
    if (lateDepositMonths > 0) {
      warnings.push(`Late Deposit ${lateDepositMonths} mo past ${dueIso} → ${intRef} Interest ₹${interest1_5Pct.toFixed(2)}.`);
    }

    const status: EvaluatedTdsRow["status"] = !cls.valid
      ? "PAN_206AA_20PCT"
      : shortDeduction > 1
        ? "SHORT_OR_MISSING_TDS"
        : interest201_1A > 0
          ? "INTEREST_DUE"
          : "OK";

    return {
      ...row,
      pan: panClean || "PANNOTAVBL",
      paymentDate: payIso,
      deductionDate: dedIso,
      deducteeType: cls.entity,
      deducteeRpuCode: cls.rpuCode,
      panValid: cls.valid,
      resolvedSection: rule.sectionCode,
      ita2025Section: rule.ita2025Section,
      nsdlSectionCode: rule.nsdlChallanCode,
      statutoryRatePct,
      appliedRatePct,
      expectedTds,
      shortDeduction,
      dueDepositDate: dueIso,
      lateDeductionMonths,
      lateDepositMonths,
      interest201_1A,
      monthKey: dedIso.slice(0, 7),
      warnings,
      status,
    };
  });

  // Group into Monthly + Section + Deductee Major Head (0020 Company / 0021 Non-Company) Challan 281 Payment Batches
  const groupMap = new Map<string, EvaluatedTdsRow[]>();
  for (const r of evaluatedRows) {
    const deducteeMajor: "0020" | "0021" = r.deducteeType === "COMPANY" ? "0020" : "0021";
    const gk = `${r.monthKey}::${r.nsdlSectionCode}::${deducteeMajor}`;
    const arr = groupMap.get(gk) || [];
    arr.push(r);
    groupMap.set(gk, arr);
  }

  const returnDueIso = getQuarterDueDateIso(fyStart, quarter);
  const lateReturnDays =
    asOfIso > returnDueIso
      ? Math.max(0, Math.round((Date.parse(asOfIso) - Date.parse(returnDueIso)) / 86400000))
      : 0;
  const totalQuarterlyTdsCap = round2(
    evaluatedRows.reduce((s, r) => s + Math.max(r.deductedTds, r.expectedTds), 0)
  );
  let remaining234EFee =
    lateReturnDays > 0 ? Math.min(totalQuarterlyTdsCap, lateReturnDays * 200) : 0;
  const usedCsiIndices = new Set<number>();
  const challanGuidance: ChallanGuidanceGroup[] = [];

  Array.from(groupMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .forEach(([gk, grp]) => {
      const [monthKey, nsdlSec, majorHeadToken] = gk.split("::");
      const majorHead: "0020" | "0021" = majorHeadToken === "0020" ? "0020" : "0021";
      const tdsTaxAmount = round2(grp.reduce((s, r) => s + Math.max(r.deductedTds, r.expectedTds), 0));
      const interestAmount = round2(grp.reduce((s, r) => s + r.interest201_1A, 0));
      const fee234E = remaining234EFee > 0 ? round2(Math.min(tdsTaxAmount, remaining234EFee)) : 0;
      if (fee234E > 0) remaining234EFee = round2(Math.max(0, remaining234EFee - fee234E));
      const totalChallanPayable = round2(tdsTaxAmount + interestAmount + fee234E);
      const dueDate = monthKey ? computeChallanDueDateIso(`${monthKey}-15`) : "";
      const sampleRow = grp.find((x) => x.bsrCode || x.challanNo);
      let csiIdx = csiChallans.findIndex(
        (c, i) =>
          !usedCsiIndices.has(i) &&
          ((sampleRow?.challanNo &&
            c.challanSerialNo === sampleRow.challanNo &&
            (!sampleRow.bsrCode || c.bsrCode === sampleRow.bsrCode)) ||
            (c.sectionCode === nsdlSec && Math.abs(c.totalAmount - totalChallanPayable) <= 5))
      );
      if (csiIdx < 0) {
        csiIdx = csiChallans.findIndex(
          (c, i) => !usedCsiIndices.has(i) && Math.abs(c.totalAmount - totalChallanPayable) <= 5
        );
      }
      const csiMatch = csiIdx >= 0 ? csiChallans[csiIdx] : null;
      if (csiIdx >= 0) usedCsiIndices.add(csiIdx);
      const bsrCode = csiMatch?.bsrCode || sampleRow?.bsrCode || "";
      const challanSerialNo = csiMatch?.challanSerialNo || sampleRow?.challanNo || "";
      const challanDate =
        csiMatch?.depositDateIso ||
        sampleRow?.depositDate ||
        "";

      const matchedCsiAmount = csiMatch ? csiMatch.totalAmount : 0;
      const csiStatus: ChallanGuidanceGroup["csiStatus"] =
        matchedCsiAmount >= totalChallanPayable - 1
          ? "MATCHED"
          : matchedCsiAmount > 0
            ? "PARTIAL"
            : "UNPAID_OR_NO_CSI";

      challanGuidance.push({
        groupKey: gk,
        monthKey,
        monthLabel: formatMonthLabel(monthKey),
        nsdlSectionCode: nsdlSec,
        sectionLabel: grp[0].resolvedSection,
        minorHead: grp[0].minorHead || "200",
        majorHead,
        dueDate,
        deducteeCount: grp.length,
        grossTotal: round2(grp.reduce((s, r) => s + r.grossAmount, 0)),
        tdsTaxAmount,
        interestAmount,
        lateFee234E: fee234E,
        totalChallanPayable,
        matchedCsiAmount,
        csiStatus,
        bsrCode,
        challanDate,
        challanSerialNo,
        stepByStepGuide: [
          `Income Tax e-Filing Portal -> e-Pay Tax -> New Payment -> Income Tax (Challan 281).`,
          `Select Tax Year ${fy} (AY ${fyStart + 1}-${String((fyStart + 2) % 100).padStart(2, "0")}), Tax Applicable: (${majorHead}) ${majorHead === "0020" ? "Company Deductees" : "Non-Company Deductees"}.`,
          `Type of Payment: (200) TDS/TCS Payable by Taxpayer | Nature Code: ${nsdlSec} (${grp[0].resolvedSection} | ${grp[0].ita2025Section}).`,
          `Fill Tax ₹${tdsTaxAmount.toFixed(2)} + Interest (${monthKey >= "2026-04" ? "Sec 399 / 201(1A)" : "Sec 201(1A)"}) ₹${interestAmount.toFixed(2)} + Fee (${monthKey >= "2026-04" ? "Sec 427 / 234E" : "Sec 234E"}) ₹${fee234E.toFixed(2)} = Total ₹${totalChallanPayable.toFixed(2)} due ${dueDate}.`,
        ],
      });
    });

  // Generate Official NSDL/Protean FVU Caret-Delimited Statement (.txt) + Pre-filled RPU Sheets
  const todayYmd = asOfIso.replace(/-/g, "");
  const totalGross = round2(evaluatedRows.reduce((s, r) => s + r.grossAmount, 0));
  const totalDeductedTds = round2(evaluatedRows.reduce((s, r) => s + r.deductedTds, 0));
  const totalExpectedTds = round2(evaluatedRows.reduce((s, r) => s + r.expectedTds, 0));
  const totalShortDeduction = round2(evaluatedRows.reduce((s, r) => s + r.shortDeduction, 0));
  const totalInterest201_1A = round2(evaluatedRows.reduce((s, r) => s + r.interest201_1A, 0));
  const totalFee234E = round2(challanGuidance.reduce((s, c) => s + c.lateFee234E, 0));
  const totalChallanPayable = round2(challanGuidance.reduce((s, c) => s + c.totalChallanPayable, 0));
  const totalCsiDeposited = round2(
    input.csiSummary && input.csiSummary.challans.length > 0
      ? input.csiSummary.totalDeposited
      : challanGuidance.reduce((s, c) => s + c.matchedCsiAmount, 0)
  );

  const totalChallanTds = round2(challanGuidance.reduce((s, c) => s + c.tdsTaxAmount, 0));
  const fvuLines: string[] = [];
  fvuLines.push(`1^FH^NS1^R^${todayYmd}^1^D^${fvuField(tan)}^EASYACCOUNT-TDS-UTILITY^`);
  fvuLines.push(
    `2^BH^1^${challanGuidance.length || 1}^${formType}^${quarter}^${fyStart}${String((fyStart + 1) % 100).padStart(2, "0")}^${fvuField(tan)}^${fvuField(pan)}^${fvuField(deductorObj.name)}^${category === "COMPANY" ? "K" : "M"}^${fvuField(deductorObj.address)}^${fvuField(deductorObj.stateName)}^${fvuField(deductorObj.pincode)}^${fvuField(deductorObj.responsibleName)}^${fvuField(deductorObj.responsibleDesignation)}^${totalGross.toFixed(2)}^${totalChallanTds.toFixed(2)}^`
  );

  let lineSeq = 3;
  const esc = (v: string | number) => csvSafeCell(v);
  const rpuChallanRows: string[] = [
    [
      "Challan Sl No",
      "Section Code",
      "TDS (Rs)",
      "Surcharge",
      "Education Cess",
      "Interest u/s 201(1A)",
      "Fee u/s 234E",
      "Others",
      "Total Tax Deposited",
      "BSR Code (7 digits)",
      "Date of Deposit (DD/MM/YYYY)",
      "Challan Serial No (5 digits)",
      "Minor Head (200/400)",
    ]
      .map(esc)
      .join(","),
  ];
  const rpuDeducteeRows: string[] = [
    [
      "Challan Sl No Ref",
      "Deductee Sl No",
      "Deductee Code (01-Co / 02-NonCo)",
      "Deductee PAN",
      "Deductee Name",
      "Section Code",
      "Date of Payment (DD/MM/YYYY)",
      "Date of Deduction (DD/MM/YYYY)",
      "Amount Paid/Credited",
      "TDS Amount",
      "Surcharge",
      "Cess",
      "Total Tax Deducted",
      "Rate (%)",
      "Reason Code (C=Higher 206AA / Empty)",
    ]
      .map(esc)
      .join(","),
  ];

  challanGuidance.forEach((ch, chIdx) => {
    const chSerialIdx = chIdx + 1;
    const chGroupRows = evaluatedRows.filter(
      (r) => `${r.monthKey}::${r.nsdlSectionCode}::${r.deducteeType === "COMPANY" ? "0020" : "0021"}` === ch.groupKey
    );
    const chDateSlash = ch.challanDate ? toDmySlash(ch.challanDate) : "";
    const chDateCompact = ch.challanDate ? ch.challanDate.replace(/-/g, "") : "";
    const serialOut = ch.challanSerialNo || "";

    fvuLines.push(
      `${lineSeq++}^CD^1^${chSerialIdx}^${chGroupRows.length}^${ch.tdsTaxAmount.toFixed(2)}^0.00^0.00^${ch.interestAmount.toFixed(2)}^${ch.lateFee234E.toFixed(2)}^0.00^${ch.totalChallanPayable.toFixed(2)}^${ch.nsdlSectionCode}^${ch.bsrCode}^${chDateCompact}^${serialOut}^${ch.minorHead}^N^`
    );

    rpuChallanRows.push(
      [
        chSerialIdx,
        ch.nsdlSectionCode,
        ch.tdsTaxAmount.toFixed(2),
        "0.00",
        "0.00",
        ch.interestAmount.toFixed(2),
        ch.lateFee234E.toFixed(2),
        "0.00",
        ch.totalChallanPayable.toFixed(2),
        ch.bsrCode,
        chDateSlash,
        serialOut,
        ch.minorHead,
      ]
        .map(esc)
        .join(",")
    );

    chGroupRows.forEach((dr, dIdx) => {
      const tdsForRow = Math.max(dr.deductedTds, dr.expectedTds);
      const reasonCode = !dr.panValid ? "C" : "";
      fvuLines.push(
        `${lineSeq++}^DD^1^${chSerialIdx}^${dIdx + 1}^${dr.deducteeRpuCode}^${fvuField(dr.pan)}^${fvuField(dr.deducteeName)}^${dr.nsdlSectionCode}^${toDmySlash(dr.paymentDate)}^${toDmySlash(dr.deductionDate)}^${dr.grossAmount.toFixed(2)}^${tdsForRow.toFixed(2)}^0.00^0.00^${tdsForRow.toFixed(2)}^${dr.statutoryRatePct.toFixed(2)}^${reasonCode}^`
      );
      rpuDeducteeRows.push(
        [
          chSerialIdx,
          dIdx + 1,
          dr.deducteeRpuCode,
          dr.pan,
          dr.deducteeName,
          dr.nsdlSectionCode,
          toDmySlash(dr.paymentDate),
          toDmySlash(dr.deductionDate),
          dr.grossAmount.toFixed(2),
          tdsForRow.toFixed(2),
          "0.00",
          "0.00",
          tdsForRow.toFixed(2),
          dr.statutoryRatePct.toFixed(2),
          reasonCode,
        ]
          .map(esc)
          .join(",")
      );
    });
  });

  const fvuInputText = fvuLines.join("\n") + "\n";
  const fvuFileName = `FVU_INPUT_${formType}_${quarter}_${tan || "PENDING_TAN"}.txt`;

  return {
    deductor: deductorObj,
    rows: evaluatedRows,
    challanGuidance,
    csiSummary: input.csiSummary || null,
    summary: {
      rowCount: evaluatedRows.length,
      totalGross,
      totalDeductedTds,
      totalExpectedTds,
      totalShortDeduction,
      totalInterest201_1A,
      totalFee234E,
      totalChallanPayable,
      totalCsiDeposited,
      netBalanceDue: round2(Math.max(0, totalChallanPayable - totalCsiDeposited)),
      missingPanRows: evaluatedRows.filter((r) => !r.panValid).length,
      shortTdsRows: evaluatedRows.filter((r) => r.shortDeduction > 1).length,
    },
    fvuInputText,
    fvuFileName,
    rpuChallanCsv: rpuChallanRows.join("\n") + "\n",
    rpuDeducteeCsv: rpuDeducteeRows.join("\n") + "\n",
  };
}
