import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import type { StatutoryPayrollConfig } from "./features";
import { csvSafeCell } from "./csv-safe";

export interface StatutoryRuleItem {
  id: string;
  authority: "EPFO" | "ESIC" | "CBDT";
  title: string;
  summary: string;
  effectiveRule: string;
  dueDateRule: string;
  portalAction: string;
  hintTip: string;
}

export const DEFAULT_STATUTORY_PAYROLL_CONFIG: Required<StatutoryPayrollConfig> = {
  epfEstablishmentCode: "",
  esicEmployerCode: "",
  pfWageCeiling: 15000,
  epfEeRate: 12,
  epsErRate: 8.33,
  epfAdminRate: 0.5,
  epfEdliRate: 0.5,
  esiWageCeiling: 21000,
  esiEeRate: 0.75,
  esiErRate: 3.25,
  epfDueDay: 15,
  esiDueDay: 15,
  ruleVersion: "FY 2025-26 / 2026-27 (EPFO ECR 2.0 + ESIC 4% Combined)",
  lastRuleSyncAt: "2026-04-01",
};

export function mergeStatutoryConfig(cfg?: StatutoryPayrollConfig | null): Required<StatutoryPayrollConfig> {
  return {
    ...DEFAULT_STATUTORY_PAYROLL_CONFIG,
    ...(cfg || {}),
    pfWageCeiling: cfg?.pfWageCeiling ?? DEFAULT_STATUTORY_PAYROLL_CONFIG.pfWageCeiling,
    epfEeRate: cfg?.epfEeRate ?? DEFAULT_STATUTORY_PAYROLL_CONFIG.epfEeRate,
    epsErRate: cfg?.epsErRate ?? DEFAULT_STATUTORY_PAYROLL_CONFIG.epsErRate,
    epfAdminRate: cfg?.epfAdminRate ?? DEFAULT_STATUTORY_PAYROLL_CONFIG.epfAdminRate,
    epfEdliRate: cfg?.epfEdliRate ?? DEFAULT_STATUTORY_PAYROLL_CONFIG.epfEdliRate,
    esiWageCeiling: cfg?.esiWageCeiling ?? DEFAULT_STATUTORY_PAYROLL_CONFIG.esiWageCeiling,
    esiEeRate: cfg?.esiEeRate ?? DEFAULT_STATUTORY_PAYROLL_CONFIG.esiEeRate,
    esiErRate: cfg?.esiErRate ?? DEFAULT_STATUTORY_PAYROLL_CONFIG.esiErRate,
    epfDueDay: cfg?.epfDueDay ?? DEFAULT_STATUTORY_PAYROLL_CONFIG.epfDueDay,
    esiDueDay: cfg?.esiDueDay ?? DEFAULT_STATUTORY_PAYROLL_CONFIG.esiDueDay,
  };
}

export const STATUTORY_PAYROLL_RULEBOOK: StatutoryRuleItem[] = [
  {
    id: "epf_rate_ceiling",
    authority: "EPFO",
    title: "EPF & EPS Statutory Contribution Split (12% EE + 12% ER + 1% Admin/EDLI)",
    summary:
      "Employee contributes 12% of PF Wages (Basic + DA). Employer matches 12%: 8.33% goes to EPS (Account 10, max Rs 1,250/mo on Rs 15,000 cap) and remaining 3.67% to EPF (Account 1).",
    effectiveRule: "Mandatory for establishments with 20+ employees or voluntary Sec 1(4). Wage Ceiling: Rs 15,000/month.",
    dueDateRule: "15th of following month via EPFO Unified Portal (ECR 2.0 #~# upload).",
    portalAction: "Upload ECR #~# .txt -> Verify Summary -> Approve & Generate TRRN Challan -> Pay via NetBanking.",
    hintTip: "Keep EPF Cap Rs 15,000 ON for standard compliance; uncheck if employee opts for higher PF on full Basic.",
  },
  {
    id: "epf_admin_edli",
    authority: "EPFO",
    title: "EPF Admin (A/c 2 @ 0.50%) & EDLI Insurance (A/c 21 @ 0.50%)",
    summary:
      "Employer additionally bears 0.50% EPF Administration Charges (minimum Rs 500/month for live return, Rs 75 if nil return) + 0.50% EDLI insurance on PF Wages (capped at Rs 15,000).",
    effectiveRule: "Account 2 = 0.50%, Account 21 (EDLI) = 0.50%, Account 22 Admin = 0% (waived).",
    dueDateRule: "Auto-included in combined monthly EPF TRRN Challan.",
    portalAction: "Automatically reconciled inside generated Challan summary.",
    hintTip: "For a member on full LOP (zero wages), report exact NCP Days in ECR so admin minimum is handled properly.",
  },
  {
    id: "epf_kyc_form11",
    authority: "EPFO",
    title: "Mandatory Form 11, Aadhaar-UAN Seed, PAN & Bank IFSC",
    summary:
      "Every new joinee must have UAN activated with Father/Husband Name, DOB, DOJ, Gender, Aadhaar (12-digit), PAN (for >Rs 50k withdrawal before 5 yrs), and seeded Bank Account + IFSC.",
    effectiveRule: "Without Aadhaar + UAN verification, EPFO ECR rejects the member record at portal upload.",
    dueDateRule: "Form 5 (New Joiners) & Form 10 (Exits) due monthly along with ECR.",
    portalAction: "EPFO Portal -> Member -> Register Individual / Form 11 KYC Approval by DSC/e-Sign.",
    hintTip: "Always collect Previous PF Member ID in Employee Profile so Form 13 PF transfer succeeds seamlessly.",
  },
  {
    id: "esic_rate_ceiling",
    authority: "ESIC",
    title: "ESIC Contribution (0.75% Employee + 3.25% Employer = 4.00%)",
    summary:
      "Applies to all employees drawing monthly Gross Wages up to Rs 21,000 (Rs 25,000 for Persons with Disability). Both EE (0.75%) and ER (3.25%) amounts are rounded UP to next rupee.",
    effectiveRule: "Mandatory in ESIC notified areas for establishments with 10+ employees. Ceiling: Rs 21,000 Gross.",
    dueDateRule: "15th of following month on esic.gov.in Employer Portal.",
    portalAction: "ESIC Portal -> Monthly Contribution -> Upload Excel/CSV -> Submit -> Generate Challan & Pay.",
    hintTip: "Once covered in a Contribution Period (Apr-Sep or Oct-Mar), ESIC continues till the period ends even if increment crosses Rs 21,000!",
  },
  {
    id: "esic_zero_days",
    authority: "ESIC",
    title: "ESIC Zero Working Day Reason Codes & LOP Compliance",
    summary:
      "If any covered employee has 0 Paid Days in a month, ESIC portal strictly rejects the CSV unless a valid Reason Code (0-11) and Last Working Day (for Left/Retired) are provided.",
    effectiveRule: "Codes: 1=On Leave, 2=Left Service (needs DOL), 4=Out of Coverage, 11=No Work.",
    dueDateRule: "Verified automatically during ESIC Monthly Contribution MC export.",
    portalAction: "Downloaded ESIC MC CSV automatically populates Reason Code 1/2 based on Attendance & Exit status.",
    hintTip: "Mark LOP/Leave properly in Attendance Register so both EPFO NCP Days & ESIC Reason Codes stay audit-proof.",
  },
  {
    id: "new_wage_code_basic",
    authority: "CBDT",
    title: "Code on Wages Best Practice (Basic >= 50% of Gross) & Form 24Q TDS",
    summary:
      "Keeping Basic + DA >= 50% of Total Gross CTC prevents sudden retroactive PF/Gratuity re-computation notices. Monthly TDS u/s 192 feeds Form 24Q quarterly returns.",
    effectiveRule: "Alert triggers automatically in Employee Profile when (Basic + DA) < 50% of Gross.",
    dueDateRule: "TDS Payment: 7th of next month; Form 24Q: Quarterly.",
    portalAction: "Auto-posted to EPF/ESI Statutory Payable & Salary Payable GL accounts.",
    hintTip: "If Basic + DA is below 50% of Gross, allowances exceeding 50% may count as PF wages during inspection.",
  },
];

export const EPF_FIELD_HINTS: Record<string, string> = {
  uan_number: "12-digit Universal Account Number from EPFO. Required for ECR #~# monthly upload.",
  esic_ip_number: "10-digit ESIC Insurance Person (IP) Number. Compulsory when Gross Salary <= Rs 21,000.",
  father_or_spouse_name: "EPFO Form 11 mandatory field: Father's name (or Husband's name for married women).",
  aadhaar_number: "12-digit Aadhaar (store full or last 4+verified). EPFO ECR requires Aadhaar-seeded UAN.",
  bank_ifsc: "11-char IFSC for EPFO KYC verification and salary NEFT/RTGS payout.",
  epf_cap_15k: "ON = PF calculated on min(Basic+DA, Rs 15,000) => max Rs 1,800 EE/ER. OFF = Full Basic.",
  esi_applicable: "Applies automatically if Gross Salary <= Rs 21,000 (0.75% EE + 3.25% ER rounded up).",
  basic_salary: "Keep Basic + DA >= 50% of Gross CTC to stay compliant with New Wage Code PF norms.",
};

export const ESIC_REASON_CODES = [
  { code: "0", label: "0 - Without Reason" },
  { code: "1", label: "1 - On Leave" },
  { code: "2", label: "2 - Left Service" },
  { code: "3", label: "3 - Retired" },
  { code: "4", label: "4 - Out of Coverage" },
  { code: "5", label: "5 - Expired" },
  { code: "6", label: "6 - Non-Implemented Area" },
  { code: "7", label: "7 - Compliance by Immediate Employer" },
  { code: "8", label: "8 - Suspension of Work" },
  { code: "9", label: "9 - Strike / Lockout" },
  { code: "10", label: "10 - Retrenchment" },
  { code: "11", label: "11 - No Work" },
] as const;

export const OFFICIAL_STATUTORY_PORTALS = [
  {
    name: "EPFO Unified Employer Portal (ECR Upload & Challan)",
    url: "https://unifiedportal-emp.epfindia.gov.in/epfo/",
    authority: "EPFO",
    steps: "Sign In -> Payments -> ECR/Return Filing -> ECR Upload -> Select Month -> Upload generated #~# TXT -> Verify & Finalize.",
  },
  {
    name: "ESIC Employer Portal (Monthly Contribution & Challan)",
    url: "https://www.esic.in/ESICInsurance1/ESICInsurancePortal/PortalLogin.aspx",
    authority: "ESIC",
    steps: "Sign In with 17-digit Employer Code -> Monthly Contribution -> Import Excel/CSV -> Submit -> Generate Challan.",
  },
  {
    name: "TRACES / Income Tax TDS Portal (Form 24Q Salary)",
    url: "https://www.tdscpc.gov.in/",
    authority: "CBDT",
    steps: "Deposit monthly u/s 192 TDS via Challan 281 by 7th -> File quarterly Form 24Q & issue Form 16.",
  },
] as const;

export interface EmployeePayInput {
  id: string;
  emp_code: string;
  full_name: string;
  uan_number?: string | null;
  esic_ip_number?: string | null;
  date_of_joining?: string | null;
  date_of_exit?: string | null;
  designation?: string | null;
  department?: string | null;
  bank_account_no?: string | null;
  bank_ifsc?: string | null;
  basic_salary: number | string;
  da_salary?: number | string | null;
  hra?: number | string | null;
  conveyance_allowance?: number | string | null;
  special_allowance?: number | string | null;
  epf_applicable?: boolean;
  epf_cap_15k?: boolean;
  esi_applicable?: boolean;
  pt_applicable?: boolean;
  pt_amount?: number | string | null;
  tds_monthly?: number | string | null;
  status?: string;
}

export interface ComputedPayrollLine {
  employeeId: string;
  empCode: string;
  employeeName: string;
  uanNumber: string;
  esicIpNumber: string;
  workingDays: number;
  paidDays: number;
  ncpDays: number;
  overtimeHours: number;
  basicEarned: number;
  hraEarned: number;
  otherEarned: number;
  overtimePay: number;
  grossEarned: number;
  pfWages: number;
  epsWages: number;
  epfEmployee: number;
  epsEmployer: number;
  epfEmployerDiff: number;
  epfEmployerTotal: number;
  epfAdminCharges: number;
  esiApplicableEffective: boolean;
  esiEmployee: number;
  esiEmployer: number;
  professionalTax: number;
  tdsDeducted: number;
  totalDeductions: number;
  netPay: number;
  totalEmployerCost: number;
  esicReasonCode: string;
  complianceWarnings: string[];
}

export function getDaysInMonth(monthKey: string): number {
  const [yStr, mStr] = (monthKey || "").split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  if (!y || !m || m < 1 || m > 12) return 30;
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function formatMonthLabel(monthKey: string): string {
  const [yStr, mStr] = (monthKey || "").split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  if (!y || !m) return monthKey;
  const dt = new Date(Date.UTC(y, m - 1, 15));
  return dt.toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
}

export function computeEmployeeSalaryBreakdown(
  emp: EmployeePayInput,
  params: {
    monthKey: string;
    paidDays: number;
    overtimeHours?: number;
    config?: StatutoryPayrollConfig | null;
  }
): ComputedPayrollLine {
  const cfg = mergeStatutoryConfig(params.config);
  const workingDays = getDaysInMonth(params.monthKey);
  const rawPaid = Number(params.paidDays);
  const paidDays = Math.max(0, Math.min(workingDays, Number.isFinite(rawPaid) ? rawPaid : workingDays));
  const ncpDays = Number(Math.max(0, workingDays - paidDays).toFixed(2));
  const rawOt = Number(params.overtimeHours);
  const otHours = Math.max(0, Number.isFinite(rawOt) ? rawOt : 0);
  const factor = workingDays > 0 ? paidDays / workingDays : 0;

  const baseBasic = Number(emp.basic_salary || 0) + Number(emp.da_salary || 0);
  const baseHra = Number(emp.hra || 0);
  const baseOther = Number(emp.conveyance_allowance || 0) + Number(emp.special_allowance || 0);
  const fixedGross = baseBasic + baseHra + baseOther;

  const basicEarned = Math.round(baseBasic * factor);
  const hraEarned = Math.round(baseHra * factor);
  const otherEarned = Math.round(baseOther * factor);
  const hourlyRate = workingDays > 0 ? fixedGross / (workingDays * 8) : 0;
  const overtimePay = otHours > 0 ? Math.round(hourlyRate * 2 * otHours) : 0;
  const grossEarned = basicEarned + hraEarned + otherEarned + overtimePay;

  // EPF Statutory Computation
  let pfWages = 0;
  let epsWages = 0;
  let epfEmployee = 0;
  let epsEmployer = 0;
  let epfEmployerDiff = 0;
  let epfEmployerTotal = 0;
  let epfAdminCharges = 0;

  if (emp.epf_applicable && paidDays > 0) {
    pfWages = emp.epf_cap_15k !== false ? Math.min(basicEarned, cfg.pfWageCeiling) : basicEarned;
    epsWages = Math.min(basicEarned, cfg.pfWageCeiling);
    epfEmployee = Math.round((pfWages * cfg.epfEeRate) / 100);
    epfEmployerTotal = Math.round((pfWages * cfg.epfEeRate) / 100);
    epsEmployer = Math.min(
      Math.round((cfg.pfWageCeiling * cfg.epsErRate) / 100),
      Math.round((epsWages * cfg.epsErRate) / 100)
    );
    epfEmployerDiff = Math.max(0, epfEmployerTotal - epsEmployer);
    // EPF A/c 2 Admin (0.5%) applies on full PF wages; A/c 21 EDLI (0.5%) is strictly capped at statutory ₹15,000 ceiling.
    const edliWages = Math.min(basicEarned, cfg.pfWageCeiling);
    epfAdminCharges = Math.round((pfWages * cfg.epfAdminRate + edliWages * cfg.epfEdliRate) / 100);
  }

  // ESIC Statutory Computation (0.75% EE + 3.25% ER rounded UP to next rupee when fixed gross <= ceiling)
  const esiApplicableEffective = Boolean(emp.esi_applicable && fixedGross > 0 && fixedGross <= cfg.esiWageCeiling);
  let esiEmployee = 0;
  let esiEmployer = 0;
  if (esiApplicableEffective && grossEarned > 0) {
    esiEmployee = Math.ceil(Number(((grossEarned * cfg.esiEeRate) / 100).toFixed(6)));
    esiEmployer = Math.ceil(Number(((grossEarned * cfg.esiErRate) / 100).toFixed(6)));
  }

  const professionalTax = paidDays > 0 && emp.pt_applicable ? Math.round(Number(emp.pt_amount || 0)) : 0;
  const tdsDeducted = paidDays > 0 ? Math.round(Number(emp.tds_monthly || 0)) : 0;
  const totalDeductions = epfEmployee + esiEmployee + professionalTax + tdsDeducted;
  const netPay = Math.max(0, grossEarned - totalDeductions);
  const totalEmployerCost = grossEarned + epfEmployerTotal + epfAdminCharges + esiEmployer;

  let esicReasonCode = "0";
  if (paidDays === 0) {
    esicReasonCode = emp.date_of_exit ? "2" : emp.status === "RESIGNED" ? "2" : "1";
  }

  const warnings: string[] = [];
  if (fixedGross > 0 && baseBasic < fixedGross * 0.5) {
    warnings.push("Basic+DA < 50% of Gross (Wage Code 50% PF risk)");
  }
  if (emp.epf_applicable && !(emp.uan_number || "").trim()) {
    warnings.push("Missing 12-digit EPF UAN");
  }
  if (esiApplicableEffective && !(emp.esic_ip_number || "").trim()) {
    warnings.push("Missing 10-digit ESIC IP No.");
  }

  return {
    employeeId: emp.id,
    empCode: emp.emp_code,
    employeeName: emp.full_name,
    uanNumber: (emp.uan_number || "").trim(),
    esicIpNumber: (emp.esic_ip_number || "").trim(),
    workingDays,
    paidDays,
    ncpDays,
    overtimeHours: otHours,
    basicEarned,
    hraEarned,
    otherEarned,
    overtimePay,
    grossEarned,
    pfWages,
    epsWages,
    epfEmployee,
    epsEmployer,
    epfEmployerDiff,
    epfEmployerTotal,
    epfAdminCharges,
    esiApplicableEffective,
    esiEmployee,
    esiEmployer,
    professionalTax,
    tdsDeducted,
    totalDeductions,
    netPay,
    totalEmployerCost,
    esicReasonCode,
    complianceWarnings: warnings,
  };
}

/**
 * Generates EPFO Unified Portal ECR 2.0 File (#~# separator) ready for direct portal upload.
 * Format: UAN#~#Member Name#~#Gross Wages#~#EPF Wages#~#EPS Wages#~#EDLI Wages#~#EPF Contr EE#~#EPS Contr ER#~#EPF-EPS Diff#~#NCP Days#~#Refund of Advances
 */
export function computeEpfoChallanSummary(lines: ComputedPayrollLine[], config?: StatutoryPayrollConfig | null) {
  const cfg = mergeStatutoryConfig(config);
  const active = lines.filter((l) => l.pfWages > 0 || l.epfEmployee > 0);
  const totalPfWages = active.reduce((s, l) => s + l.pfWages, 0);
  const totalEpsWages = active.reduce((s, l) => s + l.epsWages, 0);
  const totalEdliWages = active.reduce((s, l) => s + Math.min(l.pfWages, cfg.pfWageCeiling), 0);
  const ac1Ee = active.reduce((s, l) => s + l.epfEmployee, 0);
  const ac1ErDiff = active.reduce((s, l) => s + l.epfEmployerDiff, 0);
  const ac10Eps = active.reduce((s, l) => s + l.epsEmployer, 0);
  const rawAc2Admin = Math.round((totalPfWages * cfg.epfAdminRate) / 100);
  // Statutory EPFO rule: A/c 2 Admin minimum ₹500/month for live return (₹75 for nil return)
  const ac2Admin = active.length > 0 ? Math.max(500, rawAc2Admin) : 75;
  const ac21Edli = Math.round((totalEdliWages * cfg.epfEdliRate) / 100);
  const ac22Admin = 0; // Waived
  return {
    memberCount: active.length,
    totalPfWages,
    totalEpsWages,
    totalEdliWages,
    ac1Employee: ac1Ee,
    ac1EmployerDiff: ac1ErDiff,
    ac10Pension: ac10Eps,
    ac2Admin,
    ac2MinApplied: active.length > 0 ? rawAc2Admin < 500 : true,
    ac21Edli,
    ac22Admin,
    totalPayable: ac1Ee + ac1ErDiff + ac10Eps + ac2Admin + ac21Edli + ac22Admin,
  };
}

export function generateEpfoEcrText(
  lines: ComputedPayrollLine[],
  config?: StatutoryPayrollConfig | null
): string {
  const cfg = mergeStatutoryConfig(config);
  return lines
    .filter((l) => l.uanNumber || l.epfEmployee > 0)
    .map((l) => {
      const cleanName = l.employeeName.toUpperCase().replace(/[^A-Z0-9 .]/g, "").trim() || "MEMBER";
      const uanDigits = l.uanNumber.replace(/\D/g, "");
      const uan = uanDigits.length === 12 ? uanDigits : uanDigits || "MISSING_UAN";
      const edliWages = Math.min(l.pfWages, cfg.pfWageCeiling);
      return [
        uan,
        cleanName,
        Math.round(l.grossEarned),
        Math.round(l.pfWages),
        Math.round(l.epsWages),
        Math.round(edliWages),
        Math.round(l.epfEmployee),
        Math.round(l.epsEmployer),
        Math.round(l.epfEmployerDiff),
        Math.round(l.ncpDays),
        0,
      ].join("#~#");
    })
    .join("\n");
}

/**
 * Generates ESIC Employer Portal Monthly Contribution (MC) CSV ready for direct portal import.
 */
export function generateEsicMcCsv(lines: ComputedPayrollLine[], empMap?: Map<string, EmployeePayInput>): string {
  const header =
    "IP Number (10 Digits),IP Name,No of Days for which wages paid/payable,Total Monthly Wages,Reason Code for Zero working days,Last Working Day (DD/MM/YYYY)";
  const rows = lines
    .filter((l) => l.esiApplicableEffective || l.esicIpNumber)
    .map((l) => {
      const ip = (l.esicIpNumber || "").replace(/\D/g, "");
      const name = csvSafeCell(l.employeeName);
      const days = Math.round(l.paidDays);
      const wages = Math.round(l.grossEarned);
      const reason = days === 0 ? l.esicReasonCode : "";
      const emp = empMap?.get(l.employeeId);
      const dol =
        days === 0 && reason === "2" && emp?.date_of_exit
          ? emp.date_of_exit.split("-").reverse().join("/")
          : "";
      return [ip, name, days, wages, reason, dol].join(",");
    });
  return [header, ...rows].join("\n");
}

export function generateForm5JoinersCsv(emps: EmployeePayInput[], monthKey: string): string {
  const header = "Emp Code,Employee Name,UAN,ESIC IP No,DOJ,Basic + DA,Gross CTC,Bank A/c,IFSC";
  const rows = emps
    .filter((e) => !monthKey || (e.date_of_joining || "").startsWith(monthKey))
    .map((e) => {
      const basicDa = Number(e.basic_salary || 0) + Number(e.da_salary || 0);
      const gross =
        basicDa + Number(e.hra || 0) + Number(e.conveyance_allowance || 0) + Number(e.special_allowance || 0);
      return [
        csvSafeCell(e.emp_code),
        csvSafeCell(e.full_name),
        csvSafeCell(e.uan_number || ""),
        csvSafeCell(e.esic_ip_number || ""),
        csvSafeCell(e.date_of_joining || ""),
        basicDa,
        gross,
        csvSafeCell(e.bank_account_no || ""),
        csvSafeCell(e.bank_ifsc || ""),
      ].join(",");
    });
  return [header, ...rows].join("\n");
}

export function generateForm10ExitsCsv(
  emps: Array<EmployeePayInput & { exit_reason?: string | null }>,
  monthKey: string
): string {
  const header = "Emp Code,Employee Name,UAN,ESIC IP No,Date of Exit,Exit Reason,EPFO Reason Code";
  const rows = emps
    .filter((e) => {
      if (e.status !== "RESIGNED" && !e.date_of_exit) return false;
      if (!monthKey) return true;
      return (e.date_of_exit || "").startsWith(monthKey);
    })
    .map((e) => {
      const reason = (e.exit_reason || "Cessation (Short Service)").trim();
      const epfCode = /retir/i.test(reason) ? "R" : /death|expir/i.test(reason) ? "D" : /super/i.test(reason) ? "S" : "C";
      return [
        csvSafeCell(e.emp_code),
        csvSafeCell(e.full_name),
        csvSafeCell(e.uan_number || ""),
        csvSafeCell(e.esic_ip_number || ""),
        csvSafeCell(e.date_of_exit || ""),
        csvSafeCell(reason),
        epfCode,
      ].join(",");
    });
  return [header, ...rows].join("\n");
}

export interface ParsedEmployeeCsvRow {
  empCode: string;
  fullName: string;
  pan: string;
  uanNumber: string;
  esicIpNumber: string;
  basicSalary: number;
  daSalary: number;
  hra: number;
  conveyanceAllowance: number;
  specialAllowance: number;
  dateOfJoining: string;
  bankAccountNo: string;
  bankIfsc: string;
  department: string;
  designation: string;
  epfApplicable: boolean;
  esiApplicable: boolean;
  warnings: string[];
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"' && line[i + 1] === '"') {
      cur += '"';
      i += 1;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseEmployeeBulkCsv(csvText: string): {
  rows: ParsedEmployeeCsvRow[];
  skipped: number;
  errors: string[];
} {
  const lines = csvText
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return { rows: [], skipped: 0, errors: ["CSV needs a header row plus at least 1 employee row."] };

  const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const col = (aliases: string[], excludes: string[] = []) => {
    const exact = headers.findIndex((h) => aliases.includes(h));
    if (exact >= 0) return exact;
    return headers.findIndex(
      (h) => aliases.some((a) => h.includes(a)) && !excludes.some((ex) => h.includes(ex))
    );
  };

  const iCode = col(["empcode", "employeecode", "empid", "employeeid", "code"], ["ifsc", "pin", "hsn", "reason"]);
  const iName = col(["fullname", "employeename", "name", "employee"], ["bank", "company", "dept", "department", "code", "id"]);
  const iPan = col(["pan", "panno", "pannumber"], ["company", "panname"]);
  const iUan = col(["uan", "uanno", "uannumber"]);
  const iIp = col(["esicip", "ipno", "ipnumber", "esic", "esicno"]);
  const iBasic = col(["basic", "basicsalary", "basicpay"]);
  const iDa = col(["da", "dasalary", "dearness", "dearnessallowance"], ["date", "day", "dob", "doj", "data", "address", "deduct", "design", "dept"]);
  const iHra = col(["hra", "houserent", "houserentallowance"]);
  const iConv = col(["conveyance", "conveyanceallowance", "conv"]);
  const iSpec = col(["special", "specialallowance", "otherallowance", "allowance"], ["hra", "houserent", "conv", "dearness", "da"]);
  const iDoj = col(["doj", "dateofjoining", "joiningdate", "joining"]);
  const iAcc = col(["bankacc", "bankaccount", "accountno", "accountnumber", "acno", "account"], ["holder", "type", "name"]);
  const iIfsc = col(["ifsc", "ifsccode", "bankifsc"]);
  const iDept = col(["dept", "department"]);
  const iDesig = col(["desig", "designation", "role", "title"]);

  if (iName < 0) return { rows: [], skipped: lines.length - 1, errors: ["Missing required 'Name' column in CSV header."] };

  const rows: ParsedEmployeeCsvRow[] = [];
  const errors: string[] = [];
  let skipped = 0;

  for (let r = 1; r < lines.length; r++) {
    const cells = splitCsvLine(lines[r]);
    const get = (idx: number) => (idx >= 0 ? (cells[idx] || "").trim() : "");
    const fullName = get(iName);
    if (!fullName || fullName.length < 2) {
      skipped += 1;
      continue;
    }
    const empCode = (get(iCode) || `EMP${String(r).padStart(3, "0")}`).toUpperCase().slice(0, 32);
    const pan = get(iPan).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
    const uanNumber = get(iUan).replace(/\D/g, "").slice(0, 12);
    const esicIpNumber = get(iIp).replace(/\D/g, "").slice(0, 10);
    const basicSalary = Math.max(0, Number(get(iBasic).replace(/[^0-9.]/g, "")) || 0);
    const daSalary = Math.max(0, Number(get(iDa).replace(/[^0-9.]/g, "")) || 0);
    const hra = Math.max(0, Number(get(iHra).replace(/[^0-9.]/g, "")) || 0);
    const conveyanceAllowance = Math.max(0, Number(get(iConv).replace(/[^0-9.]/g, "")) || 0);
    const specialAllowance = Math.max(0, Number(get(iSpec).replace(/[^0-9.]/g, "")) || 0);
    const gross = basicSalary + daSalary + hra + conveyanceAllowance + specialAllowance;
    const bankIfsc = get(iIfsc).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 11);

    const warnings: string[] = [];
    if (pan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) warnings.push("Invalid PAN format");
    if (uanNumber && uanNumber.length !== 12) warnings.push("UAN should be 12 digits");
    if (esicIpNumber && esicIpNumber.length !== 10) warnings.push("ESIC IP should be 10 digits");
    if (bankIfsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bankIfsc)) warnings.push("IFSC format mismatch");
    if (gross > 0 && basicSalary + daSalary < gross * 0.5) warnings.push("Basic+DA < 50% of Gross (Wage Code)");
    if (gross <= 0) warnings.push("No salary columns found — defaulted Basic to Rs.15,000");

    rows.push({
      empCode,
      fullName,
      pan,
      uanNumber,
      esicIpNumber,
      basicSalary: gross > 0 ? basicSalary : 15000,
      daSalary,
      hra,
      conveyanceAllowance,
      specialAllowance,
      dateOfJoining: /^\d{4}-\d{2}-\d{2}$/.test(get(iDoj))
        ? get(iDoj)
        : new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
      bankAccountNo: get(iAcc),
      bankIfsc,
      department: get(iDept) || "Operations",
      designation: get(iDesig) || "Executive",
      epfApplicable: Boolean(uanNumber || basicSalary > 0),
      esiApplicable: gross > 0 ? gross <= 21000 : true,
      warnings,
    });
  }

  return { rows, skipped, errors };
}

export function computePfEsiComplianceStatus(
  emps: EmployeePayInput[],
  monthKey: string,
  asOfIso = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
  config?: StatutoryPayrollConfig | null
) {
  const cfg = mergeStatutoryConfig(config);
  const ist = new Date(Date.now() + 330 * 60_000);
  const [yStr, mStr] = (monthKey || asOfIso.slice(0, 7)).split("-");
  const y = Number(yStr) || ist.getUTCFullYear();
  const m = Number(mStr) || ist.getUTCMonth() + 1;
  const dueYear = m === 12 ? y + 1 : y;
  const dueMonth = m === 12 ? 1 : m + 1;
  const dueDay = Math.max(1, Math.min(28, cfg.epfDueDay || 15));
  const dueDateIso = `${dueYear}-${String(dueMonth).padStart(2, "0")}-${String(dueDay).padStart(2, "0")}`;

  const msPerDay = 86400000;
  const daysToDue = Math.round(
    (Date.parse(`${dueDateIso}T00:00:00Z`) - Date.parse(`${asOfIso.slice(0, 10)}T00:00:00Z`)) / msPerDay
  );

  const activeEmps = emps.filter((e) => !e.status || e.status === "ACTIVE");
  const missingUanCount = activeEmps.filter(
    (e) => e.epf_applicable && (e.uan_number || "").replace(/\D/g, "").length !== 12
  ).length;
  const missingEsicIpCount = activeEmps.filter((e) => {
    const gross =
      Number(e.basic_salary || 0) +
      Number(e.da_salary || 0) +
      Number(e.hra || 0) +
      Number(e.conveyance_allowance || 0) +
      Number(e.special_allowance || 0);
    return e.esi_applicable && gross <= cfg.esiWageCeiling && (e.esic_ip_number || "").replace(/\D/g, "").length !== 10;
  }).length;

  const isAprToSep = m >= 4 && m <= 9;
  const esicContributionPeriod = isAprToSep
    ? `Apr–Sep ${y} (Half-Yearly Return due 11 Nov ${y})`
    : `Oct ${m <= 3 ? y - 1 : y}–Mar ${m <= 3 ? y : y + 1} (Half-Yearly Return due 11 May ${m <= 3 ? y : y + 1})`;

  return {
    dueDateIso,
    daysToDue,
    isOverdue: daysToDue < 0,
    sec36vaRisk: daysToDue < 0,
    activeHeadcount: activeEmps.length,
    epfMandatoryAlert: activeEmps.length >= 20,
    esicMandatoryAlert: activeEmps.length >= 10,
    missingUanCount,
    missingEsicIpCount,
    esicContributionPeriod,
  };
}

export type PayrollNoticeForm =
  | "EPFO_7A"
  | "EPFO_14B"
  | "EPFO_7Q"
  | "EPFO_ECR_MISMATCH"
  | "ESIC_C18"
  | "ESIC_C19"
  | "ESIC_D18"
  | "ESIC_INSPECTION";

export function generateEpfoEsicNoticeReplyDraft(input: {
  formType: PayrollNoticeForm;
  employerName: string;
  establishmentCode: string;
  referenceNo: string;
  periodLabel: string;
  demandAmount: number;
  factsNote?: string;
}): { subject: string; citations: string[]; annexures: string[]; letterText: string } {
  const isEpfo = input.formType.startsWith("EPFO_");
  const authority = isEpfo
    ? "The Regional Provident Fund Commissioner (RPFC), Employees' Provident Fund Organisation"
    : "The Authorized Officer / Deputy Director, Employees' State Insurance Corporation (ESIC)";

  const citations = isEpfo
    ? [
        "Employees' Provident Funds & Miscellaneous Provisions Act, 1952 (EPF Act)",
        input.formType === "EPFO_7A"
          ? "Section 7A Inquiry — Determination of moneys due (natural justice & wage breakup verification)"
          : input.formType === "EPFO_14B"
            ? "Section 14B & Para 32A — Penal damages (mitigation for bona fide/reasonable cause; Supreme Court Hortico / Organo guidelines)"
            : input.formType === "EPFO_7Q"
              ? "Section 7Q — Simple interest @ 12% p.a. on delayed remittance"
              : "EPFO ECR 2.0 Para 36/38 — Member-wise wage reconciliation",
        "Vivekananda Vidyamandir vs RPFC (SC) — Special Allowance exclusion criteria",
      ]
    : [
        "Employees' State Insurance Act, 1948 (ESI Act)",
        input.formType === "ESIC_C18"
          ? "Form C-18 (Ad-hoc / Actual) — Section 45A determination"
          : input.formType === "ESIC_C19"
            ? "Form C-19 Recovery Certificate — Stay / reconciliation submission"
            : input.formType === "ESIC_D18"
              ? "Form D-18 Show Cause — Damages u/s 85B (Regulation 31C)"
              : "ESI Act Section 45 — Social Security Officer inspection compliance",
        "ESIC Contribution Period Rule (Apr–Sep / Oct–Mar) & Gross Wage Ceiling ₹21,000",
      ];

  const annexures = isEpfo
    ? [
        "Signed Monthly Salary Registers & Attendance / NCP Day Sheets",
        "Filed EPFO ECR 2.0 (#~#) Summary & Paid TRRN Challans",
        "Copy of Form 5 (New Joiners) & Form 10 (Exits) for the period",
        "Wage Component Breakup & Form 11 Declarations",
      ]
    : [
        "Monthly ESIC Contribution (MC) Statements & Paid Challans",
        "Employee Attendance & Zero-Working-Day Reason Code Register",
        "Headcount & Wage Ceiling Eligibility Sheet (≤ ₹21,000 Gross)",
        "Bank Payment Proof / Ledger Extract of ESIC Payable GL",
      ];

  const subject = `Written Reply to ${input.formType.replace("_", " ")} Notice Ref: ${input.referenceNo || "PENDING"} — Period ${input.periodLabel}`;
  const letterText = [
    `Date: ${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}`,
    `To,`,
    authority,
    ``,
    `Subject: ${subject}`,
    `Establishment / Employer Code: ${input.establishmentCode || "[Enter Code]"}`,
    `Demand / Disputed Amount: ₹${(Number(input.demandAmount) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`,
    ``,
    `Respected Sir/Madam,`,
    ``,
    `On behalf of ${input.employerName || "[Employer Name]"}, we respectfully acknowledge receipt of the above-referenced notice under ${input.formType.replace("_", " ")} pertaining to ${input.periodLabel}.`,
    ``,
    `1. Factual Compliance Summary:`,
    input.factsNote?.trim() ||
      `Our establishment maintains complete double-entry payroll books, employee attendance logs, KYC records (Form 11/IP numbers), and statutory challan extracts reconciled directly with our audited books of account.`,
    ``,
    `2. Statutory Basis & Legal Submissions:`,
    ...citations.map((c, i) => `   (${String.fromCharCode(97 + i)}) ${c}`),
    ``,
    `3. Documents Enclosed for Verification:`,
    ...annexures.map((a, i) => `   - Annexure ${i + 1}: ${a}`),
    ``,
    `We request your good office to kindly take the enclosed reconciliation and payment proofs on record, grant a fair opportunity of personal hearing before passing any adverse order, and drop/revise the proposed demand accordingly.`,
    ``,
    `Yours faithfully,`,
    `For ${input.employerName || "[Employer Name]"}`,
    `Authorized Signatory`,
    ``,
    `[Internal Compliance Draft — Verify figures & dates with PF/ESIC Counsel before portal upload]`,
  ].join("\n");

  return { subject, citations, annexures, letterText };
}

export function downloadEmployeePayslipPdf(params: {
  companyName: string;
  companyAddress?: string | null;
  epfCode?: string;
  esicCode?: string;
  monthLabel: string;
  employee: EmployeePayInput;
  pay: ComputedPayrollLine;
  signatureDataUrl?: string;
}) {
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const pw = doc.internal.pageSize.getWidth();

  doc.setFillColor(30, 27, 75);
  doc.rect(0, 0, pw, 30, "F");
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.text(params.companyName || "Employer", 14, 12);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  if (params.companyAddress) doc.text(params.companyAddress.slice(0, 95), 14, 18);
  doc.text(
    `EPF Est: ${params.epfCode || "Configured in F11"}   |   ESIC Code: ${params.esicCode || "Configured in F11"}`,
    14,
    24
  );

  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.text("PAYSLIP", pw - 14, 13, { align: "right" });
  doc.setFontSize(9.5);
  doc.text(params.monthLabel, pw - 14, 20, { align: "right" });

  doc.setTextColor(15, 23, 42);
  doc.setFontSize(9);
  doc.text(`Employee: ${params.employee.full_name} (${params.employee.emp_code})`, 14, 39);
  doc.text(`Designation: ${params.employee.designation || "-"}   |   Dept: ${params.employee.department || "-"}`, 14, 44.5);
  doc.text(`UAN: ${params.pay.uanNumber || "N/A"}   |   ESIC IP: ${params.pay.esicIpNumber || "N/A"}`, 14, 50);

  doc.text(`Paid Days: ${params.pay.paidDays} / ${params.pay.workingDays}`, pw - 14, 39, { align: "right" });
  doc.text(`NCP Days (LOP): ${params.pay.ncpDays}   |   OT Hrs: ${params.pay.overtimeHours}`, pw - 14, 44.5, {
    align: "right",
  });
  doc.text(
    `Bank A/c: ${params.employee.bank_account_no || "N/A"} (${params.employee.bank_ifsc || "-"})`,
    pw - 14,
    50,
    { align: "right" }
  );

  autoTable(doc, {
    startY: 56,
    head: [["Earnings", "Amount (Rs.)", "Deductions & Statutory", "Amount (Rs.)"]],
    body: [
      [
        "Basic + DA (Earned)",
        params.pay.basicEarned.toFixed(2),
        "Employee EPF (12%)",
        params.pay.epfEmployee.toFixed(2),
      ],
      [
        "HRA (Earned)",
        params.pay.hraEarned.toFixed(2),
        "Employee ESI (0.75%)",
        params.pay.esiEmployee.toFixed(2),
      ],
      [
        "Allowances & Special Pay",
        params.pay.otherEarned.toFixed(2),
        "Professional Tax (PT)",
        params.pay.professionalTax.toFixed(2),
      ],
      [
        "Overtime Pay",
        params.pay.overtimePay.toFixed(2),
        "Income Tax (TDS u/s 192)",
        params.pay.tdsDeducted.toFixed(2),
      ],
      [
        "Gross Earnings",
        params.pay.grossEarned.toFixed(2),
        "Total Deductions",
        params.pay.totalDeductions.toFixed(2),
      ],
    ],
    theme: "grid",
    headStyles: { fillColor: [76, 60, 206], fontSize: 8.5 },
    bodyStyles: { fontSize: 8.5 },
    margin: { left: 14, right: 14 },
  });

  const endY = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 112) + 8;
  doc.setFillColor(238, 242, 255);
  doc.roundedRect(14, endY, pw - 28, 14, 2, 2, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(30, 27, 75);
  doc.text(
    `NET PAYABLE SALARY: Rs. ${params.pay.netPay.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
    18,
    endY + 9
  );

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Employer Contributions -> EPF (ER): Rs.${params.pay.epfEmployerDiff} | EPS (8.33%): Rs.${params.pay.epsEmployer} | Admin+EDLI: Rs.${params.pay.epfAdminCharges} | ESIC (3.25%): Rs.${params.pay.esiEmployer}`,
    14,
    endY + 21
  );

  if (params.signatureDataUrl && params.signatureDataUrl.startsWith("data:image/")) {
    try {
      const fmt = params.signatureDataUrl.includes("image/png") ? "PNG" : "JPEG";
      doc.addImage(params.signatureDataUrl, fmt, pw - 52, endY + 26, 36, 12);
    } catch {
      // Ignore malformed image data URL
    }
  }
  doc.setFont("helvetica", "bold");
  doc.text("Authorized Signatory", pw - 14, endY + 42, { align: "right" });

  doc.save(`Payslip_${params.employee.emp_code}_${params.monthLabel.replace(/\s+/g, "_")}.pdf`);
}
