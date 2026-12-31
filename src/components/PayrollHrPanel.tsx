"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import {
  AlertTriangle,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  Download,
  ExternalLink,
  FileSpreadsheet,
  HelpCircle,
  History,
  Landmark,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import type { Entity } from "@/db/schema";
import { UniversalReportDrilldownModal, type DrilldownTarget } from "./UniversalReportDrilldownModal";
import { parseEntityFeatures, type StatutoryPayrollConfig } from "@/lib/features";
import {
  computeEmployeeSalaryBreakdown,
  computeEpfoChallanSummary,
  DEFAULT_STATUTORY_PAYROLL_CONFIG,
  downloadEmployeePayslipPdf,
  EPF_FIELD_HINTS,
  formatMonthLabel,
  generateEpfoEcrText,
  generateEsicMcCsv,
  generateForm5JoinersCsv,
  generateForm10ExitsCsv,
  getDaysInMonth,
  mergeStatutoryConfig,
  OFFICIAL_STATUTORY_PORTALS,
  STATUTORY_PAYROLL_RULEBOOK,
  type EmployeePayInput,
  type StatutoryRuleItem,
} from "@/lib/payroll-statutory";
import {
  PayrollBulkCsvImportBox,
  PayrollComplianceBanner,
  PayrollPortalChallansAndNotices,
} from "./PayrollPortalHubExtras";
import { useAppDispatch } from "@/store";
import { notifySaveSuccess } from "@/store/erpSlice";

interface ApiEmployee extends EmployeePayInput {
  id: string;
  father_or_spouse_name: string;
  relationship_type: string;
  date_of_birth: string;
  gender: string;
  marital_status: string;
  date_of_exit: string;
  exit_reason: string;
  phone: string;
  email: string;
  pan: string;
  aadhaar_number: string;
  previous_pf_member_id: string;
  esic_dispensary: string;
  nominee_name: string;
  nominee_relation: string;
  international_worker: boolean;
  bank_name: string;
  profile_history?: string;
}

interface EmployeeProfileHistoryItem {
  effectiveFrom: string;
  changedAt: string;
  designation: string;
  department: string;
  basicSalary: number;
  grossSalary: number;
  epfApplicable: boolean;
  esiApplicable: boolean;
  status: string;
  note?: string;
}

interface AttendanceRecord {
  id: string;
  employee_id: string;
  attendance_date: string;
  month_key: string;
  status: "PRESENT" | "HALF_DAY" | "ABSENT" | "PAID_LEAVE" | "WEEK_OFF" | "HOLIDAY" | "LOP";
  overtime_hours: string;
  remarks: string;
}

export type PayrollTab = "employees" | "attendance" | "payroll" | "filing" | "rules";

interface PayrollHrPanelProps {
  tenantId: string;
  entities: Entity[];
  selectedEntityId: string;
  onSelectEntityId: (id: string) => void;
  activeSubTab?: PayrollTab;
  onChangeSubTab?: (tab: PayrollTab) => void;
  onReloadWorkspace: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

function downloadTextBlob(filename: string, content: string, mime = "text/plain;charset=utf-8") {
  const payload = mime.startsWith("text/csv") && !content.startsWith("\uFEFF") ? `\uFEFF${content}` : content;
  const blob = new Blob([payload], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PayrollHrPanel({
  tenantId,
  entities,
  selectedEntityId,
  onSelectEntityId,
  activeSubTab,
  onChangeSubTab,
  onReloadWorkspace,
  onStatus,
  onError,
}: PayrollHrPanelProps) {
  const dispatch = useAppDispatch();
  const currentEntity = useMemo(
    () => entities.find((e) => e.id === selectedEntityId) ?? entities[0] ?? null,
    [entities, selectedEntityId]
  );
  const entityFeatures = useMemo(
    () => parseEntityFeatures(currentEntity?.feature_flags, currentEntity?.is_gst_registered),
    [currentEntity]
  );
  const isPayrollEnabled = entityFeatures.payroll === true;

  const [internalSubTab, setInternalSubTab] = useState<PayrollTab>("employees");
  const subTab = activeSubTab ?? internalSubTab;
  const setSubTab = (next: PayrollTab) => {
    setInternalSubTab(next);
    onChangeSubTab?.(next);
  };
  const [monthKey, setMonthKey] = useState(() => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7));
  const [busy, setBusy] = useState(false);

  const [employees, setEmployees] = useState<ApiEmployee[]>([]);
  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceRecord[]>([]);
  const [rulebook, setRulebook] = useState<StatutoryRuleItem[]>(STATUTORY_PAYROLL_RULEBOOK);
  const [configForm, setConfigForm] = useState<Required<StatutoryPayrollConfig>>(() =>
    mergeStatutoryConfig(entityFeatures.payrollConfig)
  );
  const [activeHintField, setActiveHintField] = useState<string>("uan_number");

  // Paid days / OT overrides in Run Payroll grid
  const [paidDaysOverride, setPaidDaysOverride] = useState<Record<string, string>>({});
  const [otOverride, setOtOverride] = useState<Record<string, string>>({});
  const [lastVoucherNo, setLastVoucherNo] = useState<string | null>(null);

  // Employee Form Modal
  const [todayIst] = useState(() =>
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  );
  const [showEmpModal, setShowEmpModal] = useState(false);
  const [editEmpId, setEditEmpId] = useState<string | null>(null);
  const [empCode, setEmpCode] = useState("");
  const [fullName, setFullName] = useState("");
  const [fatherOrSpouseName, setFatherOrSpouseName] = useState("");
  const [relationshipType, setRelationshipType] = useState<"FATHER" | "HUSBAND">("FATHER");
  const [dob, setDob] = useState("1996-01-01");
  const [gender, setGender] = useState<"M" | "F" | "T">("M");
  const [maritalStatus, setMaritalStatus] = useState<"SINGLE" | "MARRIED">("SINGLE");
  const [doj, setDoj] = useState(
    () =>
      currentEntity?.books_beginning_from ||
      new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  );
  const [doe, setDoe] = useState("");
  const [exitReason, setExitReason] = useState("");
  const [designation, setDesignation] = useState("Executive");
  const [department, setDepartment] = useState("Operations");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [pan, setPan] = useState("");
  const [aadhaar, setAadhaar] = useState("");
  const [uanNumber, setUanNumber] = useState("");
  const [prevPfId, setPrevPfId] = useState("");
  const [esicIp, setEsicIp] = useState("");
  const [esicDispensary, setEsicDispensary] = useState("");
  const [nomineeName, setNomineeName] = useState("");
  const [nomineeRel, setNomineeRel] = useState("Spouse / Mother");
  const [internationalWorker, setInternationalWorker] = useState(false);
  const [bankName, setBankName] = useState("");
  const [bankAcc, setBankAcc] = useState("");
  const [bankIfsc, setBankIfsc] = useState("");
  const [basicSalary, setBasicSalary] = useState("15000");
  const [daSalary, setDaSalary] = useState("0");
  const [hra, setHra] = useState("5000");
  const [conveyance, setConveyance] = useState("0");
  const [specialAllow, setSpecialAllow] = useState("0");
  const [epfApplicable, setEpfApplicable] = useState(true);
  const [epfCap15k, setEpfCap15k] = useState(true);
  const [esiApplicable, setEsiApplicable] = useState(true);
  const [ptApplicable, setPtApplicable] = useState(false);
  const [ptAmount, setPtAmount] = useState("0");
  const [tdsMonthly, setTdsMonthly] = useState("0");
  const [empStatus, setEmpStatus] = useState<"ACTIVE" | "INACTIVE" | "RESIGNED">("ACTIVE");
  const [empEffectiveFrom, setEmpEffectiveFrom] = useState(
    () =>
      currentEntity?.books_beginning_from ||
      new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  );
  const [empChangeNote, setEmpChangeNote] = useState("");
  const [historyEmp, setHistoryEmp] = useState<ApiEmployee | null>(null);

  useEffect(() => {
    if (!showEmpModal && !historyEmp) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (showEmpModal) setShowEmpModal(false);
        else setHistoryEmp(null);
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [showEmpModal, historyEmp]);

  // Attendance Day Focus
  const [selectedAttDate, setSelectedAttDate] = useState(() =>
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  );

  const loadSeqRef = useRef(0);
  const lastEntityIdRef = useRef<string | null>(null);

  async function loadPayrollData() {
    if (!currentEntity) return;
    const seq = ++loadSeqRef.current;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/accounting/payroll?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(
          currentEntity.id
        )}&monthKey=${encodeURIComponent(monthKey)}`
      );
      const json = await res.json().catch(() => ({}));
      if (seq !== loadSeqRef.current) return;
      if (!res.ok) throw new Error(json.error || "Failed to load payroll data");
      setEmployees(json.employees || []);
      setAttendanceLogs(json.attendanceLogs || []);
      if (Array.isArray(json.rulebook)) setRulebook(json.rulebook);
      if (json.statutoryConfig) setConfigForm(mergeStatutoryConfig(json.statutoryConfig));
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      onError(err instanceof Error ? err.message : "Failed to load payroll");
    } finally {
      if (seq === loadSeqRef.current) setBusy(false);
    }
  }

  useEffect(() => {
    const nextCfg = mergeStatutoryConfig(entityFeatures.payrollConfig);
    const entityChanged = lastEntityIdRef.current !== null && lastEntityIdRef.current !== (currentEntity?.id ?? null);
    lastEntityIdRef.current = currentEntity?.id ?? null;
    queueMicrotask(() => {
      setConfigForm(nextCfg);
      setPaidDaysOverride({});
      setOtOverride({});
      setLastVoucherNo(null);
      if (entityChanged) {
        setEmployees([]);
        setAttendanceLogs([]);
      }
      void loadPayrollData();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentEntity?.id, monthKey]);

  function openNewEmployeeModal() {
    setEditEmpId(null);
    setEmpCode(`EMP-${String(employees.length + 1).padStart(3, "0")}`);
    setFullName("");
    setFatherOrSpouseName("");
    setRelationshipType("FATHER");
    setDob("1996-01-01");
    setGender("M");
    setMaritalStatus("SINGLE");
    setDoj(
      currentEntity?.books_beginning_from ||
        new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
    );
    setDoe("");
    setExitReason("");
    setDesignation("Executive");
    setDepartment("Operations");
    setPhone("");
    setEmail("");
    setPan("");
    setAadhaar("");
    setUanNumber("");
    setPrevPfId("");
    setEsicIp("");
    setEsicDispensary("");
    setNomineeName("");
    setNomineeRel("Spouse / Mother");
    setInternationalWorker(false);
    setBankName("");
    setBankAcc("");
    setBankIfsc("");
    setBasicSalary("12000");
    setDaSalary("0");
    setHra("5000");
    setConveyance("1500");
    setSpecialAllow("0");
    setEpfApplicable(true);
    setEpfCap15k(true);
    setEsiApplicable(true);
    setPtApplicable(false);
    setPtAmount("0");
    setTdsMonthly("0");
    setEmpStatus("ACTIVE");
    setEmpEffectiveFrom(
      currentEntity?.books_beginning_from ||
        new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
    );
    setEmpChangeNote("Initial Joining Profile");
    setShowEmpModal(true);
  }

  function openEditEmployeeModal(emp: ApiEmployee) {
    setEditEmpId(emp.id);
    setEmpCode(emp.emp_code);
    setFullName(emp.full_name);
    setFatherOrSpouseName(emp.father_or_spouse_name || "");
    setRelationshipType(emp.relationship_type === "HUSBAND" ? "HUSBAND" : "FATHER");
    setDob(emp.date_of_birth || "");
    setGender(emp.gender === "F" ? "F" : emp.gender === "T" ? "T" : "M");
    setMaritalStatus(emp.marital_status === "MARRIED" ? "MARRIED" : "SINGLE");
    setDoj(emp.date_of_joining || todayIst);
    setDoe(emp.date_of_exit || "");
    setExitReason(emp.exit_reason || "");
    setDesignation(emp.designation || "");
    setDepartment(emp.department || "Operations");
    setPhone(emp.phone || "");
    setEmail(emp.email || "");
    setPan(emp.pan || "");
    setAadhaar(emp.aadhaar_number || "");
    setUanNumber(emp.uan_number || "");
    setPrevPfId(emp.previous_pf_member_id || "");
    setEsicIp(emp.esic_ip_number || "");
    setEsicDispensary(emp.esic_dispensary || "");
    setNomineeName(emp.nominee_name || "");
    setNomineeRel(emp.nominee_relation || "");
    setInternationalWorker(Boolean(emp.international_worker));
    setBankName(emp.bank_name || "");
    setBankAcc(emp.bank_account_no || "");
    setBankIfsc(emp.bank_ifsc || "");
    setBasicSalary(String(emp.basic_salary || 0));
    setDaSalary(String(emp.da_salary || 0));
    setHra(String(emp.hra || 0));
    setConveyance(String(emp.conveyance_allowance || 0));
    setSpecialAllow(String(emp.special_allowance || 0));
    setEpfApplicable(Boolean(emp.epf_applicable));
    setEpfCap15k(emp.epf_cap_15k !== false);
    setEsiApplicable(Boolean(emp.esi_applicable));
    setPtApplicable(Boolean(emp.pt_applicable));
    setPtAmount(String(emp.pt_amount || 0));
    setTdsMonthly(String(emp.tds_monthly || 0));
    setEmpStatus(emp.status === "INACTIVE" ? "INACTIVE" : emp.status === "RESIGNED" ? "RESIGNED" : "ACTIVE");
    setEmpEffectiveFrom(todayIst);
    setEmpChangeNote("");
    setShowEmpModal(true);
  }

  async function togglePayrollModule(enable: boolean) {
    if (!currentEntity) return;
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/accounting/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "SYNC_RULES",
          tenantId,
          entityId: currentEntity.id,
          enablePayroll: enable,
          payrollConfig: configForm,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to update Payroll module flag");
      await onReloadWorkspace();
      onStatus(
        enable
          ? `Payroll, HR, Attendance & EPF/ESIC enabled for ${currentEntity.company_code}!`
          : `Payroll module disabled for ${currentEntity.company_code}.`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Toggle failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveEmployee(e: React.FormEvent) {
    e.preventDefault();
    if (!currentEntity) return;
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/accounting/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "UPSERT_EMPLOYEE",
          tenantId,
          entityId: currentEntity.id,
          employeeId: editEmpId || undefined,
          empCode,
          fullName,
          fatherOrSpouseName,
          relationshipType,
          dateOfBirth: dob,
          gender,
          maritalStatus,
          dateOfJoining: doj,
          dateOfExit: doe,
          exitReason,
          designation,
          department,
          phone,
          email,
          pan,
          aadhaarNumber: aadhaar,
          uanNumber,
          previousPfMemberId: prevPfId,
          esicIpNumber: esicIp,
          esicDispensary,
          nomineeName,
          nomineeRelation: nomineeRel,
          internationalWorker,
          bankName,
          bankAccountNo: bankAcc,
          bankIfsc,
          basicSalary: Math.max(0, Number(basicSalary) || 0),
          daSalary: Math.max(0, Number(daSalary) || 0),
          hra: Math.max(0, Number(hra) || 0),
          conveyanceAllowance: Math.max(0, Number(conveyance) || 0),
          specialAllowance: Math.max(0, Number(specialAllow) || 0),
          epfApplicable,
          epfCap15k,
          esiApplicable,
          ptApplicable,
          ptAmount: Math.max(0, Number(ptAmount) || 0),
          tdsMonthly: Math.max(0, Number(tdsMonthly) || 0),
          status: empStatus,
          effectiveFrom: empEffectiveFrom,
          changeNote: empChangeNote,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to save employee profile");
      setShowEmpModal(false);
      await loadPayrollData();
      onStatus(`Saved Employee Profile: ${fullName} (${empCode}) ✓`);
      dispatch(
        notifySaveSuccess({
          kind: "LEDGER",
          title: `Employee ${fullName} Saved ✓`,
          subtitle: `EPF/ESIC KYC & Salary structure updated for ${currentEntity.company_code}.`,
          nextStepLabel: "Mark Attendance or Run Payroll",
        })
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save employee");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteEmployee(emp: ApiEmployee) {
    if (!currentEntity) return;
    if (typeof window !== "undefined" && !window.confirm(`Remove employee ${emp.full_name} (${emp.emp_code})?`)) return;
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "DELETE_EMPLOYEE",
          tenantId,
          entityId: currentEntity.id,
          employeeId: emp.id,
        }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || "Failed to remove employee");
      }
      await loadPayrollData();
      onStatus(`Removed employee ${emp.full_name}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleMarkAttendance(
    entries: Array<{
      employeeId: string;
      attendanceDate: string;
      status: AttendanceRecord["status"];
      overtimeHours?: number;
      remarks?: string;
    }>
  ) {
    if (!currentEntity || entries.length === 0) return;
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/accounting/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "BULK_ATTENDANCE",
          tenantId,
          entityId: currentEntity.id,
          monthKey,
          entries,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Attendance save failed");
      await loadPayrollData();
      onStatus(`Updated Attendance Register (${json.count} entry/entries saved ✓)`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Attendance save failed");
    } finally {
      setBusy(false);
    }
  }

  const workingDays = useMemo(() => getDaysInMonth(monthKey), [monthKey]);
  const attendanceSummaryByEmp = useMemo(() => {
    const map = new Map<
      string,
      { present: number; halfDay: number; paidLeave: number; lopAbsent: number; otHours: number }
    >();
    for (const log of attendanceLogs) {
      const cur = map.get(log.employee_id) || {
        present: 0,
        halfDay: 0,
        paidLeave: 0,
        lopAbsent: 0,
        otHours: 0,
      };
      if (log.status === "PRESENT" || log.status === "WEEK_OFF" || log.status === "HOLIDAY") cur.present += 1;
      else if (log.status === "PAID_LEAVE") cur.paidLeave += 1;
      else if (log.status === "HALF_DAY") cur.halfDay += 1;
      else if (log.status === "ABSENT" || log.status === "LOP") cur.lopAbsent += 1;
      cur.otHours += Number(log.overtime_hours || 0);
      map.set(log.employee_id, cur);
    }
    return map;
  }, [attendanceLogs]);

  const activeEmployees = useMemo(() => employees.filter((e) => e.status === "ACTIVE"), [employees]);

  const computedPreviewLines = useMemo(() => {
    return activeEmployees.map((emp) => {
      const att = attendanceSummaryByEmp.get(emp.id);
      const inferredPaid = att
        ? Math.max(0, workingDays - att.lopAbsent - att.halfDay * 0.5)
        : workingDays;
      const rawPaid =
        paidDaysOverride[emp.id] !== undefined && paidDaysOverride[emp.id] !== ""
          ? Number(paidDaysOverride[emp.id])
          : inferredPaid;
      const paidDays = Number.isFinite(rawPaid) ? Math.min(workingDays, Math.max(0, rawPaid)) : inferredPaid;
      const rawOt =
        otOverride[emp.id] !== undefined && otOverride[emp.id] !== ""
          ? Number(otOverride[emp.id])
          : att?.otHours || 0;
      const otHours = Number.isFinite(rawOt) ? Math.max(0, rawOt) : att?.otHours || 0;
      return computeEmployeeSalaryBreakdown(emp, {
        monthKey,
        paidDays,
        overtimeHours: otHours,
        config: configForm,
      });
    });
  }, [activeEmployees, attendanceSummaryByEmp, workingDays, paidDaysOverride, otOverride, monthKey, configForm]);

  const totals = useMemo(() => {
    return computedPreviewLines.reduce(
      (acc, r) => ({
        gross: acc.gross + r.grossEarned,
        epfEe: acc.epfEe + r.epfEmployee,
        epfErDiff: acc.epfErDiff + r.epfEmployerDiff,
        epsEr: acc.epsEr + r.epsEmployer,
        epfAdmin: acc.epfAdmin + r.epfAdminCharges,
        esiEe: acc.esiEe + r.esiEmployee,
        esiEr: acc.esiEr + r.esiEmployer,
        pt: acc.pt + r.professionalTax,
        tds: acc.tds + r.tdsDeducted,
        net: acc.net + r.netPay,
      }),
      { gross: 0, epfEe: 0, epfErDiff: 0, epsEr: 0, epfAdmin: 0, esiEe: 0, esiEr: 0, pt: 0, tds: 0, net: 0 }
    );
  }, [computedPreviewLines]);

  const ecrTextPreview = useMemo(
    () => generateEpfoEcrText(computedPreviewLines, configForm),
    [computedPreviewLines, configForm]
  );
  const epfoChallan = useMemo(
    () => computeEpfoChallanSummary(computedPreviewLines, configForm),
    [computedPreviewLines, configForm]
  );
  const esicCsvPreview = useMemo(() => {
    const empMap = new Map(activeEmployees.map((e) => [e.id, e]));
    return generateEsicMcCsv(computedPreviewLines, empMap);
  }, [computedPreviewLines, activeEmployees]);

  async function handleRunAndPostPayroll(postVoucher = true) {
    if (!currentEntity) return;
    setBusy(true);
    onError(null);
    try {
      const overrides = computedPreviewLines.map((l) => ({
        employeeId: l.employeeId,
        paidDays: l.paidDays,
        overtimeHours: l.overtimeHours,
      }));
      const res = await fetch("/api/accounting/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "RUN_PAYROLL",
          tenantId,
          entityId: currentEntity.id,
          monthKey,
          postVoucher,
          overrides,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Payroll run failed");
      setLastVoucherNo(json.voucherNumber || null);
      await Promise.all([loadPayrollData(), onReloadWorkspace()]);
      onStatus(
        `Payroll processed for ${formatMonthLabel(monthKey)}${
          json.voucherNumber ? ` & Posted Double-Entry Voucher ${json.voucherNumber}` : ""
        }! EPFO ECR & ESIC MC files are ready.`
      );
      dispatch(
        notifySaveSuccess({
          kind: "VOUCHER",
          title: `Payroll ${formatMonthLabel(monthKey)} Processed ✓`,
          subtitle: json.voucherNumber
            ? `Posted Voucher ${json.voucherNumber} • Net Pay Rs.${totals.net.toLocaleString("en-IN")}`
            : `Computed ${computedPreviewLines.length} staff payouts`,
          nextStepLabel: "Download EPFO ECR / ESIC CSV",
        })
      );
      setSubTab("filing");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Payroll run failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveStatutoryConfig(syncNow = false) {
    if (!currentEntity) return;
    setBusy(true);
    try {
      const nextCfg = syncNow
        ? {
            ...DEFAULT_STATUTORY_PAYROLL_CONFIG,
            ...configForm,
            lastRuleSyncAt: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
          }
        : configForm;
      const res = await fetch("/api/accounting/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "SYNC_RULES",
          tenantId,
          entityId: currentEntity.id,
          enablePayroll: true,
          payrollConfig: nextCfg,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to save EPF/ESIC config");
      if (json.payrollConfig) setConfigForm(mergeStatutoryConfig(json.payrollConfig));
      await onReloadWorkspace();
      onStatus(
        syncNow
          ? `Synced Latest EPF & ESIC Rules (${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}) ✓`
          : `Saved EPF & ESIC Statutory Codes & Rates for ${currentEntity.company_code} ✓`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to sync statutory settings");
    } finally {
      setBusy(false);
    }
  }

  // Modal Form live compliance check
  const modalBasicDa = (Number(basicSalary) || 0) + (Number(daSalary) || 0);
  const modalGross =
    modalBasicDa + (Number(hra) || 0) + (Number(conveyance) || 0) + (Number(specialAllow) || 0);
  const modalBasicPct = modalGross > 0 ? Math.round((modalBasicDa / modalGross) * 100) : 100;

  const [drillTarget, setDrillTarget] = useState<DrilldownTarget | null>(null);
  const [empSearch, setEmpSearch] = useState("");
  const [empStatusFilter, setEmpStatusFilter] = useState<"ALL" | "ACTIVE" | "RESIGNED" | "MISSING_KYC">("ALL");
  const filteredEmployees = useMemo(() => {
    const q = empSearch.trim().toLowerCase();
    return employees.filter((e) => {
      if (empStatusFilter === "ACTIVE" && e.status && e.status !== "ACTIVE") return false;
      if (empStatusFilter === "RESIGNED" && e.status !== "RESIGNED" && !e.date_of_exit) return false;
      if (empStatusFilter === "MISSING_KYC") {
        const missUan = e.epf_applicable && (e.uan_number || "").replace(/\D/g, "").length !== 12;
        const missIp = e.esi_applicable && (e.esic_ip_number || "").replace(/\D/g, "").length !== 10;
        if (!missUan && !missIp) return false;
      }
      if (!q) return true;
      return `${e.emp_code} ${e.full_name} ${e.pan} ${e.uan_number} ${e.esic_ip_number} ${e.department} ${e.designation}`.toLowerCase().includes(q);
    });
  }, [employees, empSearch, empStatusFilter]);

  return (
    <div className="space-y-4">
      {/* Header Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Users className="h-4 w-4 text-[#4c3cce]" />
              Employee Management, Attendance Register, Payroll &amp; EPF/ESI Filing
            </h2>
            <p className="text-xs text-slate-500">
              Opt-in User Toggle Module • Live EPFO ECR 2.0 (#~#), ESIC Monthly Contribution CSV, Payslips &amp; Statutory Rules
            </p>
          </div>
          <select
            value={currentEntity?.id || ""}
            onChange={(e) => onSelectEntityId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800"
          >
            {entities.map((e) => (
              <option key={e.id} value={e.id}>
                {e.company_code} — {e.name}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={`/?tab=payroll&payrollTab=${encodeURIComponent(subTab)}&entityId=${encodeURIComponent(currentEntity?.id || "ALL")}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
          >
            Open in New Tab <ExternalLink className="h-3 w-3" />
          </a>
          <button
            type="button"
            onClick={() => setDrillTarget({ sourceReport: "Payroll / EPF / ESI", title: "Payroll, Salaries & Statutory Contributions", mode: "PAYROLL", entityIds: currentEntity ? [currentEntity.id] : [] })}
            className="rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1.5 text-xs font-bold text-[#4c3cce] hover:bg-indigo-100"
          >
            Drill Down (Month → Voucher)
          </button>
          <input
            type="month"
            value={monthKey}
            onChange={(e) => {
              const next = e.target.value;
              setMonthKey(next);
              if (/^\d{4}-\d{2}$/.test(next) && !selectedAttDate.startsWith(next)) {
                const maxDay = getDaysInMonth(next);
                const curDay = Math.min(maxDay, Math.max(1, Number(selectedAttDate.slice(8, 10)) || 1));
                setSelectedAttDate(`${next}-${String(curDay).padStart(2, "0")}`);
              }
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono font-semibold text-slate-800"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => togglePayrollModule(!isPayrollEnabled)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
              isPayrollEnabled
                ? "border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                : "border-slate-300 bg-slate-100 text-slate-700 hover:bg-indigo-50"
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            {isPayrollEnabled ? "Payroll / EPF / ESI: ON" : "Payroll: OFF (Click to Enable)"}
          </button>
        </div>
      </div>

      {/* Disabled Guard Banner — Only runs when user toggles ON */}
      {!isPayrollEnabled ? (
        <div className="rounded-2xl border-2 border-dashed border-indigo-200 bg-indigo-50/60 p-8 text-center space-y-3">
          <Landmark className="h-9 w-9 text-[#4c3cce] mx-auto" />
          <h3 className="text-base font-bold text-slate-900">
            Payroll, Employee Profiles, Attendance &amp; EPF/ESIC Return Module is OFF for {currentEntity?.name}
          </h3>
          <p className="text-xs text-slate-600 max-w-xl mx-auto">
            As configured, statutory Payroll, Attendance, EPFO ECR 2.0, and ESIC filing stay dormant until you switch this module ON for the selected company. Enable it below whenever needed.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => togglePayrollModule(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-[#4c3cce] px-5 py-2.5 text-xs font-bold text-white shadow hover:bg-[#3f31b8]"
          >
            <CheckCircle2 className="h-4 w-4" />
            Enable Employees, Attendance, EPF &amp; ESIC Now
          </button>
        </div>
      ) : (
        <>
          <PayrollComplianceBanner employees={employees} monthKey={monthKey} config={configForm} />

          {/* Sub-Navigation Pills */}
          <div className="flex flex-wrap items-center gap-2 bg-white border border-slate-200 rounded-xl p-2 shadow-sm">
            {(
              [
                ["employees", `1. Employee Master & KYC (${employees.length})`, Users],
                ["attendance", "2. Attendance Register", CalendarDays],
                ["payroll", `3. Monthly Payroll & Payslips (${formatMonthLabel(monthKey)})`, Landmark],
                ["filing", "4. Auto EPF ECR / ESIC Filing & Portals", FileSpreadsheet],
                ["rules", "5. Live ESI/EPF Rules, Hints & Rates", BookOpen],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  subTab === id
                    ? "bg-[#4c3cce] text-white shadow-sm"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          {/* ================= TAB 1: EMPLOYEE MASTER & FORM 11 KYC ================= */}
          {subTab === "employees" && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Saved Employee Directory (EPFO Form 11 + ESIC IP + Bank KYC)
                  </h3>
                  <p className="text-xs text-slate-500">
                    All profiles persist in PostgreSQL. Auto-validates 12-digit UAN, 10-digit ESIC IP, Aadhaar/PAN, Bank IFSC &amp; 50% Basic ratio.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <PayrollBulkCsvImportBox
                    tenantId={tenantId}
                    entityId={currentEntity?.id || ""}
                    onImported={loadPayrollData}
                    onStatus={onStatus}
                    onError={onError}
                  />
                  <button
                    type="button"
                    onClick={openNewEmployeeModal}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#3f31b8]"
                  >
                    <UserPlus className="h-3.5 w-3.5" /> Add Employee Profile
                  </button>
                </div>
              </div>

              {employees.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <input
                    value={empSearch}
                    onChange={(e) => setEmpSearch(e.target.value)}
                    placeholder="Search code, name, PAN, UAN, ESIC IP, dept..."
                    className="flex-1 min-w-[200px] rounded-lg border border-slate-300 px-3 py-1.5"
                  />
                  <select
                    value={empStatusFilter}
                    onChange={(e) => setEmpStatusFilter(e.target.value as typeof empStatusFilter)}
                    className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-semibold"
                  >
                    <option value="ALL">All ({employees.length})</option>
                    <option value="ACTIVE">Active</option>
                    <option value="RESIGNED">Exited / Resigned</option>
                    <option value="MISSING_KYC">Missing UAN / ESIC IP</option>
                  </select>
                </div>
              )}

              {employees.length === 0 ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
                  No employees registered yet for {currentEntity?.name}. Click <b>Add Employee Profile</b> above to add your first employee with UAN &amp; ESIC details.
                </div>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                      <tr>
                        <th className="px-3 py-2">Emp Code / Name</th>
                        <th className="px-3 py-2">EPF UAN / PAN</th>
                        <th className="px-3 py-2">ESIC IP No.</th>
                        <th className="px-3 py-2 text-right">Basic+DA</th>
                        <th className="px-3 py-2 text-right">Fixed Gross</th>
                        <th className="px-3 py-2">Statutory Flags</th>
                        <th className="px-3 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredEmployees.map((emp) => {
                        const basic = Number(emp.basic_salary || 0) + Number(emp.da_salary || 0);
                        const gross =
                          basic +
                          Number(emp.hra || 0) +
                          Number(emp.conveyance_allowance || 0) +
                          Number(emp.special_allowance || 0);
                        const esiAuto = emp.esi_applicable && gross <= configForm.esiWageCeiling;
                        return (
                          <tr key={emp.id} className="hover:bg-slate-50">
                            <td className="px-3 py-2">
                              <div className="font-bold text-slate-900">
                                {emp.emp_code} — {emp.full_name}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {emp.designation || "Staff"} • {emp.department || "Ops"} • DOJ: {emp.date_of_joining}
                              </div>
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px]">
                              <div>UAN: {emp.uan_number || <span className="text-amber-600">Pending</span>}</div>
                              <div className="text-[10px] text-slate-500">PAN: {emp.pan || "-"}</div>
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px]">
                              {emp.esic_ip_number || (esiAuto ? <span className="text-amber-600">Need IP No</span> : "Exempt (>21k)")}
                            </td>
                            <td className="px-3 py-2 text-right font-mono">₹{basic.toLocaleString("en-IN")}</td>
                            <td className="px-3 py-2 text-right font-mono font-bold text-slate-900">
                              ₹{gross.toLocaleString("en-IN")}
                            </td>
                            <td className="px-3 py-2">
                              <div className="flex flex-wrap gap-1 text-[10px]">
                                <span
                                  className={`rounded px-1.5 py-0.5 font-semibold ${
                                    emp.epf_applicable ? "bg-indigo-50 text-[#4c3cce]" : "bg-slate-100 text-slate-500"
                                  }`}
                                >
                                  {emp.epf_applicable ? (emp.epf_cap_15k ? "EPF 15k Cap" : "EPF Full") : "No EPF"}
                                </span>
                                <span
                                  className={`rounded px-1.5 py-0.5 font-semibold ${
                                    esiAuto ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"
                                  }`}
                                >
                                  {esiAuto ? "ESI 4%" : "ESI N/A"}
                                </span>
                              </div>
                            </td>
                            <td className="px-3 py-2 text-right space-x-2">
                              <button
                                type="button"
                                onClick={() => setHistoryEmp(emp)}
                                className="inline-flex items-center gap-0.5 text-slate-600 font-semibold hover:text-[#4c3cce]"
                                title="View Job Profile & Salary History"
                              >
                                <History className="h-3.5 w-3.5" /> History
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditEmployeeModal(emp)}
                                className="text-[#4c3cce] font-semibold hover:underline"
                              >
                                Edit / KYC
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteEmployee(emp)}
                                className="text-rose-600 hover:text-rose-800"
                                title="Delete Employee"
                              >
                                <Trash2 className="h-3.5 w-3.5 inline" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ================= TAB 2: ATTENDANCE REGISTER ================= */}
          {subTab === "attendance" && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Attendance Register &amp; LOP / Overtime Tracker ({formatMonthLabel(monthKey)} — {workingDays} Days)
                  </h3>
                  <p className="text-xs text-slate-500">
                    ABSENT / LOP reduces Paid Days (increases EPF NCP Days &amp; prorates ESIC wages automatically).
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="date"
                    value={selectedAttDate}
                    onChange={(e) => setSelectedAttDate(e.target.value)}
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono"
                  />
                  <button
                    type="button"
                    disabled={busy || activeEmployees.length === 0}
                    onClick={() =>
                      handleMarkAttendance(
                        activeEmployees.map((emp) => ({
                          employeeId: emp.id,
                          attendanceDate: selectedAttDate,
                          status: "PRESENT",
                          overtimeHours: 0,
                        }))
                      )
                    }
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    Mark All Present ({selectedAttDate})
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                    <tr>
                      <th className="px-3 py-2">Employee</th>
                      <th className="px-3 py-2">Mark Status for {selectedAttDate}</th>
                      <th className="px-3 py-2 text-right">Marked Present / PL</th>
                      <th className="px-3 py-2 text-right">Half-Days</th>
                      <th className="px-3 py-2 text-right">LOP / Absent</th>
                      <th className="px-3 py-2 text-right">OT Hours</th>
                      <th className="px-3 py-2 text-right">Effective Paid Days / {workingDays}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeEmployees.map((emp) => {
                      const todayLog = attendanceLogs.find(
                        (a) => a.employee_id === emp.id && a.attendance_date === selectedAttDate
                      );
                      const sum = attendanceSummaryByEmp.get(emp.id) || {
                        present: 0,
                        halfDay: 0,
                        paidLeave: 0,
                        lopAbsent: 0,
                        otHours: 0,
                      };
                      const effectivePaid = Math.max(0, workingDays - sum.lopAbsent - sum.halfDay * 0.5);
                      return (
                        <tr key={emp.id} className="hover:bg-slate-50">
                          <td className="px-3 py-2 font-semibold text-slate-900">
                            {emp.emp_code} — {emp.full_name}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap gap-1">
                              {(
                                [
                                  ["PRESENT", "P", "bg-emerald-100 text-emerald-800 border-emerald-300"],
                                  ["HALF_DAY", "HD", "bg-amber-100 text-amber-800 border-amber-300"],
                                  ["PAID_LEAVE", "PL", "bg-sky-100 text-sky-800 border-sky-300"],
                                  ["WEEK_OFF", "WO", "bg-slate-100 text-slate-700 border-slate-300"],
                                  ["LOP", "LOP", "bg-rose-100 text-rose-800 border-rose-300"],
                                ] as const
                              ).map(([st, shortLabel, activeCls]) => (
                                <button
                                  key={st}
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    handleMarkAttendance([
                                      {
                                        employeeId: emp.id,
                                        attendanceDate: selectedAttDate,
                                        status: st,
                                        overtimeHours: Number(todayLog?.overtime_hours || 0),
                                      },
                                    ])
                                  }
                                  className={`rounded border px-2 py-0.5 text-[10px] font-bold transition ${
                                    todayLog?.status === st
                                      ? activeCls
                                      : "border-slate-200 bg-white text-slate-500 hover:bg-slate-50"
                                  }`}
                                >
                                  {shortLabel}
                                </button>
                              ))}
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  handleMarkAttendance([
                                    {
                                      employeeId: emp.id,
                                      attendanceDate: selectedAttDate,
                                      status: todayLog?.status || "PRESENT",
                                      overtimeHours: Number(todayLog?.overtime_hours || 0) + 2,
                                    },
                                  ])
                                }
                                className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce]"
                                title="Add +2 OT Hours on this date"
                              >
                                +2h OT
                              </button>
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right font-mono">{sum.present + sum.paidLeave}</td>
                          <td className="px-3 py-2 text-right font-mono">{sum.halfDay}</td>
                          <td className="px-3 py-2 text-right font-mono text-rose-600">{sum.lopAbsent}</td>
                          <td className="px-3 py-2 text-right font-mono">{sum.otHours}h</td>
                          <td className="px-3 py-2 text-right font-mono font-bold text-[#4c3cce]">
                            {effectivePaid} / {workingDays}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ================= TAB 3: MONTHLY PAYROLL RUN & PAYSLIPS ================= */}
          {subTab === "payroll" && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Monthly Salary Computation, EPF/ESIC Breakdown &amp; Double-Entry Voucher ({formatMonthLabel(monthKey)})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Review auto-computed Paid Days, EPF (12%+12%+1%), ESIC (0.75%+3.25% rounded up), PT &amp; TDS before posting.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy || computedPreviewLines.length === 0}
                  onClick={() => handleRunAndPostPayroll(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-4 py-2 text-xs font-bold text-white hover:bg-[#3f31b8]"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Process Payroll &amp; Post Voucher
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <div className="text-[10px] text-slate-500 uppercase font-bold">Total Gross Earned</div>
                  <div className="text-base font-bold font-mono text-slate-900">₹{totals.gross.toLocaleString("en-IN")}</div>
                </div>
                <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3">
                  <div className="text-[10px] text-[#4c3cce] uppercase font-bold">EPF Challan (EE+ER+Adm)</div>
                  <div className="text-base font-bold font-mono text-[#4c3cce]">
                    ₹{(totals.epfEe + totals.epfErDiff + totals.epsEr + totals.epfAdmin).toLocaleString("en-IN")}
                  </div>
                </div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                  <div className="text-[10px] text-emerald-700 uppercase font-bold">ESIC Challan (0.75%+3.25%)</div>
                  <div className="text-base font-bold font-mono text-emerald-800">
                    ₹{(totals.esiEe + totals.esiEr).toLocaleString("en-IN")}
                  </div>
                </div>
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                  <div className="text-[10px] text-amber-700 uppercase font-bold">PT + TDS u/s 192</div>
                  <div className="text-base font-bold font-mono text-amber-900">
                    ₹{(totals.pt + totals.tds).toLocaleString("en-IN")}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-900 bg-slate-900 p-3 text-white">
                  <div className="text-[10px] text-slate-300 uppercase font-bold">Total Net Salary Payout</div>
                  <div className="text-base font-bold font-mono">₹{totals.net.toLocaleString("en-IN")}</div>
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                    <tr>
                      <th className="px-2.5 py-2">Employee</th>
                      <th className="px-2.5 py-2 text-center">Paid Days</th>
                      <th className="px-2.5 py-2 text-center">OT Hrs</th>
                      <th className="px-2.5 py-2 text-right">Gross Earned</th>
                      <th className="px-2.5 py-2 text-right">EPF EE / ER</th>
                      <th className="px-2.5 py-2 text-right">ESI EE / ER</th>
                      <th className="px-2.5 py-2 text-right">PT / TDS</th>
                      <th className="px-2.5 py-2 text-right">Net Pay</th>
                      <th className="px-2.5 py-2 text-right">Payslip</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {computedPreviewLines.map((line) => {
                      const emp = activeEmployees.find((e) => e.id === line.employeeId);
                      if (!emp) return null;
                      return (
                        <tr key={line.employeeId} className="hover:bg-slate-50">
                          <td className="px-2.5 py-2">
                            <div className="font-semibold text-slate-900">{line.employeeName}</div>
                            {line.complianceWarnings.length > 0 && (
                              <div className="text-[10px] text-amber-700 flex items-center gap-1">
                                <AlertTriangle className="h-3 w-3" /> {line.complianceWarnings[0]}
                              </div>
                            )}
                          </td>
                          <td className="px-2.5 py-2 text-center">
                            <input
                              type="number"
                              min={0}
                              max={workingDays}
                              step="0.5"
                              value={paidDaysOverride[line.employeeId] ?? String(line.paidDays)}
                              onChange={(e) =>
                                setPaidDaysOverride((prev) => ({ ...prev, [line.employeeId]: e.target.value }))
                              }
                              className="w-16 rounded border border-slate-300 px-1.5 py-0.5 text-center font-mono"
                            />
                          </td>
                          <td className="px-2.5 py-2 text-center">
                            <input
                              type="number"
                              min={0}
                              step="0.5"
                              value={otOverride[line.employeeId] ?? String(line.overtimeHours)}
                              onChange={(e) =>
                                setOtOverride((prev) => ({ ...prev, [line.employeeId]: e.target.value }))
                              }
                              className="w-14 rounded border border-slate-300 px-1.5 py-0.5 text-center font-mono"
                            />
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono">₹{line.grossEarned.toLocaleString("en-IN")}</td>
                          <td className="px-2.5 py-2 text-right font-mono text-[11px]">
                            ₹{line.epfEmployee} / ₹{line.epfEmployerTotal}
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono text-[11px]">
                            ₹{line.esiEmployee} / ₹{line.esiEmployer}
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono text-[11px]">
                            ₹{line.professionalTax} / ₹{line.tdsDeducted}
                          </td>
                          <td className="px-2.5 py-2 text-right font-mono font-bold text-[#4c3cce]">
                            ₹{line.netPay.toLocaleString("en-IN")}
                          </td>
                          <td className="px-2.5 py-2 text-right">
                            <button
                              type="button"
                              onClick={() =>
                                downloadEmployeePayslipPdf({
                                  companyName: currentEntity?.name || "My Business",
                                  companyAddress: currentEntity?.address,
                                  epfCode: configForm.epfEstablishmentCode,
                                  esicCode: configForm.esicEmployerCode,
                                  monthLabel: formatMonthLabel(monthKey),
                                  employee: emp,
                                  pay: line,
                                  signatureDataUrl: entityFeatures.signatureDataUrl,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-0.5 text-[10px] font-semibold hover:bg-indigo-50"
                            >
                              <Download className="h-3 w-3" /> PDF
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ================= TAB 4: AUTOMATED EPFO ECR / ESIC PORTAL RETURN FILING ================= */}
          {subTab === "filing" && (
            <div className="space-y-4">
              {lastVoucherNo && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-900">
                  Balanced Double-Entry Payroll Voucher <span className="font-mono">{lastVoucherNo}</span> posted! Upload the ready statutory return files below on EPFO &amp; ESIC portals before {configForm.epfDueDay}th of next month.
                </div>
              )}

              {/* Pre-Filing KYC & Establishment Validation Checks */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 space-y-1">
                  <div className="font-bold text-[#4c3cce] flex items-center justify-between">
                    <span>EPFO ECR 2.0 Pre-Filing Validation</span>
                    {!configForm.epfEstablishmentCode && (
                      <button type="button" onClick={() => setSubTab("rules")} className="underline text-[11px]">
                        Setup EPF Code
                      </button>
                    )}
                  </div>
                  <div className="text-slate-700">
                    Missing 12-Digit UAN:{" "}
                    <span className="font-bold text-rose-700">
                      {activeEmployees.filter((e) => e.epf_applicable && (!e.uan_number || e.uan_number.replace(/\D/g, "").length !== 12)).length}
                    </span>{" "}
                    | Due Date: <span className="font-semibold">{configForm.epfDueDay}th of next month</span>
                  </div>
                  <div className="text-[11px] text-slate-600">
                    Challan A/c Breakup: A/c 1 (EE+ER Diff) ₹{totals.epfEe + totals.epfErDiff} • A/c 10 EPS (8.33%) ₹{totals.epsEr} • A/c 2+21 (Admin/EDLI) ₹{totals.epfAdmin}
                  </div>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 space-y-1">
                  <div className="font-bold text-emerald-800 flex items-center justify-between">
                    <span>ESIC Monthly &amp; Half-Yearly Return Check</span>
                    {!configForm.esicEmployerCode && (
                      <button type="button" onClick={() => setSubTab("rules")} className="underline text-[11px]">
                        Setup ESIC Code
                      </button>
                    )}
                  </div>
                  <div className="text-slate-700">
                    Missing 10-Digit IP No (Gross ≤ ₹{configForm.esiWageCeiling.toLocaleString("en-IN")}):{" "}
                    <span className="font-bold text-rose-700">
                      {activeEmployees.filter((e) => {
                        if (!e.esi_applicable) return false;
                        const gross =
                          (Number(e.basic_salary) || 0) +
                          (Number(e.da_salary) || 0) +
                          (Number(e.hra) || 0) +
                          (Number(e.conveyance_allowance) || 0) +
                          (Number(e.special_allowance) || 0);
                        return gross <= configForm.esiWageCeiling && (!e.esic_ip_number || e.esic_ip_number.replace(/\D/g, "").length !== 10);
                      }).length}
                    </span>{" "}
                    | Half-Yearly Return: <span className="font-semibold">Apr–Sep (11 Nov) / Oct–Mar (11 May)</span>
                  </div>
                  <div className="text-[11px] text-slate-600">
                    EE 0.75%: ₹{totals.esiEe} • ER 3.25%: ₹{totals.esiEr} • Total ESIC Challan: ₹{totals.esiEe + totals.esiEr}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* EPFO ECR Card */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-bold text-slate-900">EPFO Unified Portal — ECR 2.0 File (#~#)</h4>
                      <p className="text-[11px] text-slate-500">
                        Est. Code: <span className="font-mono font-semibold">{configForm.epfEstablishmentCode || "Set in Tab 5"}</span> • A/c 1: ₹{epfoChallan.ac1Employee + epfoChallan.ac1EmployerDiff} • A/c 10 EPS: ₹{epfoChallan.ac10Pension} • A/c 2 Admin: ₹{epfoChallan.ac2Admin}{epfoChallan.ac2MinApplied ? " (min)" : ""} • A/c 21 EDLI: ₹{epfoChallan.ac21Edli} • <strong>TRRN: ₹{epfoChallan.totalPayable}</strong>
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={!ecrTextPreview}
                      onClick={() =>
                        downloadTextBlob(`EPFO_ECR_${monthKey}.txt`, ecrTextPreview)
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
                    >
                      <Download className="h-3.5 w-3.5" /> Download ECR .TXT
                    </button>
                  </div>
                  <pre className="rounded-lg bg-slate-900 text-emerald-300 p-3 text-[11px] font-mono overflow-x-auto max-h-40">
                    {ecrTextPreview || "Add employees with 12-digit UAN & EPF enabled to preview ECR #~# rows."}
                  </pre>
                </div>

                {/* ESIC MC CSV Card */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-bold text-slate-900">ESIC Portal — Monthly Contribution (MC) CSV</h4>
                      <p className="text-[11px] text-slate-500">
                        ESIC Employer Code: <span className="font-mono font-semibold">{configForm.esicEmployerCode || "Set in Tab 5"}</span> • EE 0.75%: ₹{totals.esiEe} • ER 3.25%: ₹{totals.esiEr}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextBlob(`ESIC_MC_${monthKey}.csv`, esicCsvPreview, "text/csv;charset=utf-8")
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                    >
                      <Download className="h-3.5 w-3.5" /> Download ESIC CSV
                    </button>
                  </div>
                  <pre className="rounded-lg bg-slate-900 text-sky-300 p-3 text-[11px] font-mono overflow-x-auto max-h-40">
                    {esicCsvPreview}
                  </pre>
                </div>
              </div>

              {/* Form 5 New Joiners + Official Direct Portal Launchers */}
              <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-bold text-slate-900">Direct Statutory Portal Filing &amp; New Joiner Registers</h4>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextBlob(
                          `Form5_Joiners_${monthKey}.csv`,
                          generateForm5JoinersCsv(employees, monthKey),
                          "text/csv;charset=utf-8"
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                    >
                      <Download className="h-3.5 w-3.5" /> Form 5 Joiners CSV
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadTextBlob(
                          `Form10_Exits_${monthKey}.csv`,
                          generateForm10ExitsCsv(employees, monthKey),
                          "text/csv;charset=utf-8"
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                    >
                      <Download className="h-3.5 w-3.5" /> Form 10 Exits CSV
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {OFFICIAL_STATUTORY_PORTALS.map((portal) => (
                    <div key={portal.name} className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-col justify-between gap-2 text-xs">
                      <div>
                        <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                          {portal.authority}
                        </span>
                        <div className="font-bold text-slate-900 mt-1">{portal.name}</div>
                        <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">{portal.steps}</p>
                      </div>
                      <a
                        href={portal.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#1c1f2e] px-3 py-1.5 font-semibold text-white hover:bg-slate-800"
                      >
                        Open Official Portal <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    </div>
                  ))}
                </div>
              </div>

              <PayrollPortalChallansAndNotices
                tenantId={tenantId}
                entityId={currentEntity?.id || ""}
                monthKey={monthKey}
                epfCode={configForm.epfEstablishmentCode}
                esicCode={configForm.esicEmployerCode}
                onStatus={onStatus}
                onError={onError}
              />
            </div>
          )}

          {/* ================= TAB 5: LIVE ESI / EPF RULES, HINTS & RATE CONFIG ================= */}
          {subTab === "rules" && (
            <div className="space-y-4">
              <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Employer EPF / ESIC Portal Codes &amp; Auto-Updated Statutory Ceilings
                    </h3>
                    <p className="text-xs text-slate-500">
                      Rule Version: <span className="font-semibold text-slate-800">{configForm.ruleVersion}</span> • Last Synced:{" "}
                      <span className="font-mono">{configForm.lastRuleSyncAt}</span>
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleSaveStatutoryConfig(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Sync Latest Rules
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleSaveStatutoryConfig(false)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#3f31b8]"
                    >
                      Save Statutory Settings
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">EPFO Establishment Code</label>
                    <input
                      value={configForm.epfEstablishmentCode}
                      onChange={(e) => setConfigForm((p) => ({ ...p, epfEstablishmentCode: e.target.value.toUpperCase() }))}
                      placeholder="DLCPM0012345000"
                      className="w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono uppercase"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">ESIC Employer 17-Digit Code</label>
                    <input
                      value={configForm.esicEmployerCode}
                      onChange={(e) => setConfigForm((p) => ({ ...p, esicEmployerCode: e.target.value }))}
                      placeholder="11000123450000999"
                      className="w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">EPF Wage Ceiling (Rs)</label>
                    <input
                      type="number"
                      min={0}
                      value={configForm.pfWageCeiling}
                      onChange={(e) => setConfigForm((p) => ({ ...p, pfWageCeiling: Math.max(0, Number(e.target.value) || 0) }))}
                      className="w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">ESIC Gross Ceiling (Rs)</label>
                    <input
                      type="number"
                      min={0}
                      value={configForm.esiWageCeiling}
                      onChange={(e) => setConfigForm((p) => ({ ...p, esiWageCeiling: Math.max(0, Number(e.target.value) || 0) }))}
                      className="w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {rulebook.map((rule) => (
                  <div key={rule.id} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="rounded bg-indigo-100 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                        {rule.authority} RULE
                      </span>
                      <span className="text-[10px] text-slate-500 font-semibold">Due: {rule.dueDateRule}</span>
                    </div>
                    <h4 className="font-bold text-slate-900">{rule.title}</h4>
                    <p className="text-slate-600 leading-relaxed">{rule.summary}</p>
                    <div className="rounded bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-[11px] text-amber-900">
                      <b>Compliance Hint:</b> {rule.hintTip}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      <b>Portal Step:</b> {rule.portalAction}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* ================= EMPLOYEE CREATE / EDIT FORM 11 + EPF + ESIC MODAL ================= */}
      {showEmpModal && (
        <div role="dialog" aria-modal="true" aria-label="Employee Profile" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <form
            onSubmit={handleSaveEmployee}
            className="w-full max-w-4xl bg-white rounded-2xl shadow-2xl overflow-hidden text-xs my-auto border border-slate-200"
          >
            <div className="bg-[#1c1f2e] text-white px-5 py-3 flex items-center justify-between">
              <span className="font-bold text-sm">
                {editEmpId ? `Alter Employee Profile: ${fullName}` : "Create Employee (EPFO Form 11 + ESIC IP + KYC)"}
              </span>
              <button type="button" onClick={() => setShowEmpModal(false)} className="text-slate-300 hover:text-white">
                ✕
              </button>
            </div>

            <div className="p-4 max-h-[80vh] overflow-y-auto space-y-4">
              {/* Contextual EPF / ESIC Hint Banner */}
              <div className="rounded-xl border border-indigo-200 bg-indigo-50 px-3.5 py-2 flex items-start gap-2 text-indigo-900">
                <HelpCircle className="h-4 w-4 text-[#4c3cce] shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold">Live Statutory Hint: </span>
                  {EPF_FIELD_HINTS[activeHintField] ||
                    "Fill EPF UAN (12 digits), Father/Husband Name, Aadhaar, PAN, Bank IFSC & Salary structure."}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Emp Code *</label>
                  <input required value={empCode} onChange={(e) => setEmpCode(e.target.value.toUpperCase())} className="w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono uppercase" />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">Full Name (As per Aadhaar/UAN) *</label>
                  <input required value={fullName} onChange={(e) => setFullName(e.target.value)} className="w-full rounded border border-slate-300 px-2.5 py-1.5 font-semibold" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Status</label>
                  <select value={empStatus} onChange={(e) => setEmpStatus(e.target.value as typeof empStatus)} className="w-full rounded border border-slate-300 px-2.5 py-1.5">
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="INACTIVE">INACTIVE</option>
                    <option value="RESIGNED">RESIGNED / LEFT</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-indigo-700 mb-1">Effective From Date</label>
                  <input
                    type="date"
                    value={empEffectiveFrom}
                    onChange={(e) => setEmpEffectiveFrom(e.target.value)}
                    className="w-full rounded border border-indigo-300 bg-indigo-50/40 px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block font-semibold text-slate-700 mb-1">Profile / Salary Revision Reason (Saved to History)</label>
                  <input
                    value={empChangeNote}
                    onChange={(e) => setEmpChangeNote(e.target.value)}
                    placeholder="e.g. Promoted to Senior Executive, Annual Appraisal, Department Transfer"
                    className="w-full rounded border border-slate-300 px-2.5 py-1.5"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Father / Spouse Name</label>
                  <input
                    value={fatherOrSpouseName}
                    onFocus={() => setActiveHintField("father_or_spouse_name")}
                    onChange={(e) => setFatherOrSpouseName(e.target.value)}
                    placeholder="Mandatory for Form 11"
                    className="w-full rounded border border-slate-300 px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Relation / Gender</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <select value={relationshipType} onChange={(e) => setRelationshipType(e.target.value as "FATHER" | "HUSBAND")} className="rounded border border-slate-300 px-2 py-1.5">
                      <option value="FATHER">Father</option>
                      <option value="HUSBAND">Husband</option>
                    </select>
                    <select value={gender} onChange={(e) => setGender(e.target.value as "M" | "F" | "T")} className="rounded border border-slate-300 px-2 py-1.5">
                      <option value="M">Male</option>
                      <option value="F">Female</option>
                      <option value="T">Other</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Date of Birth / Joining</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input type="date" value={dob} onChange={(e) => setDob(e.target.value)} className="rounded border border-slate-300 px-1.5 py-1 font-mono" />
                    <input type="date" value={doj} onChange={(e) => setDoj(e.target.value)} className="rounded border border-slate-300 px-1.5 py-1 font-mono" />
                  </div>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Designation / Dept</label>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input value={designation} onChange={(e) => setDesignation(e.target.value)} placeholder="Role" className="rounded border border-slate-300 px-2 py-1.5" />
                    <input value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="Dept" className="rounded border border-slate-300 px-2 py-1.5" />
                  </div>
                </div>
              </div>

              {/* EPF / ESIC / Aadhaar / PAN / Bank KYC */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">12-Digit EPF UAN</label>
                  <input
                    value={uanNumber}
                    onFocus={() => setActiveHintField("uan_number")}
                    onChange={(e) => setUanNumber(e.target.value.replace(/\D/g, "").slice(0, 12))}
                    placeholder="101234567890"
                    className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">10-Digit ESIC IP No.</label>
                  <input
                    value={esicIp}
                    onFocus={() => setActiveHintField("esic_ip_number")}
                    onChange={(e) => setEsicIp(e.target.value.replace(/\D/g, "").slice(0, 10))}
                    placeholder="3112345678"
                    className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Aadhaar (12 digits)</label>
                  <input
                    value={aadhaar}
                    onFocus={() => setActiveHintField("aadhaar_number")}
                    onChange={(e) => setAadhaar(e.target.value.replace(/\D/g, "").slice(0, 12))}
                    placeholder="12-digit Aadhaar"
                    className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">PAN Number</label>
                  <input value={pan} onChange={(e) => setPan(e.target.value.toUpperCase())} placeholder="ABCDE1234F" className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase" />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Bank Account No.</label>
                  <input value={bankAcc} onChange={(e) => setBankAcc(e.target.value)} className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Bank IFSC Code</label>
                  <input
                    value={bankIfsc}
                    onFocus={() => setActiveHintField("bank_ifsc")}
                    onChange={(e) => setBankIfsc(e.target.value.toUpperCase())}
                    placeholder="SBIN0001234"
                    className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Previous PF Member ID / ESIC Dispensary</label>
                  <input value={prevPfId} onChange={(e) => setPrevPfId(e.target.value.toUpperCase())} placeholder="Prev PF ID (Form 13)" className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Nominee Name &amp; Relation</label>
                  <input value={nomineeName} onChange={(e) => setNomineeName(e.target.value)} placeholder="Form 2 Nominee" className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5" />
                </div>
              </div>

              {/* Monthly Salary Structure + Wage Code Warning */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">Monthly Salary Components &amp; Statutory Applicability</span>
                  <span
                    className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                      modalBasicPct < 50 ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-800"
                    }`}
                  >
                    Gross: ₹{modalGross.toLocaleString("en-IN")} • Basic+DA Ratio: {modalBasicPct}%{" "}
                    {modalBasicPct < 50 ? "(Warning: Keep >= 50% per Wage Code)" : "✓"}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Basic Pay</label>
                    <input
                      type="number"
                      value={basicSalary}
                      onFocus={() => setActiveHintField("basic_salary")}
                      onChange={(e) => setBasicSalary(e.target.value)}
                      className="w-full rounded border border-slate-300 px-2 py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">DA</label>
                    <input type="number" value={daSalary} onChange={(e) => setDaSalary(e.target.value)} className="w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">HRA</label>
                    <input type="number" value={hra} onChange={(e) => setHra(e.target.value)} className="w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Conveyance</label>
                    <input type="number" value={conveyance} onChange={(e) => setConveyance(e.target.value)} className="w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Special Allow.</label>
                    <input type="number" value={specialAllow} onChange={(e) => setSpecialAllow(e.target.value)} className="w-full rounded border border-slate-300 px-2 py-1.5 font-mono" />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">Monthly TDS / PT</label>
                    <div className="grid grid-cols-2 gap-1">
                      <input type="number" value={tdsMonthly} onChange={(e) => setTdsMonthly(e.target.value)} placeholder="TDS" className="w-full rounded border border-slate-300 px-1.5 py-1.5 font-mono" />
                      <input type="number" value={ptAmount} onChange={(e) => setPtAmount(e.target.value)} placeholder="PT" className="w-full rounded border border-slate-300 px-1.5 py-1.5 font-mono" />
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap gap-3 pt-1">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={epfApplicable} onChange={(e) => setEpfApplicable(e.target.checked)} />
                    <span>EPF Applicable (12%)</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer" onMouseEnter={() => setActiveHintField("epf_cap_15k")}>
                    <input type="checkbox" checked={epfCap15k} onChange={(e) => setEpfCap15k(e.target.checked)} />
                    <span>Cap PF Wage at ₹{configForm.pfWageCeiling.toLocaleString("en-IN")}</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer" onMouseEnter={() => setActiveHintField("esi_applicable")}>
                    <input type="checkbox" checked={esiApplicable} onChange={(e) => setEsiApplicable(e.target.checked)} />
                    <span>ESIC Applicable (if Gross &lt;= ₹{configForm.esiWageCeiling.toLocaleString("en-IN")})</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={ptApplicable} onChange={(e) => setPtApplicable(e.target.checked)} />
                    <span>Deduct PT</span>
                  </label>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" checked={internationalWorker} onChange={(e) => setInternationalWorker(e.target.checked)} />
                    <span>International Worker</span>
                  </label>
                </div>
              </div>
            </div>

            <div className="bg-slate-50 px-5 py-3 border-t flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowEmpModal(false)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-1.5 font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-[#4c3cce] px-5 py-1.5 font-bold text-white hover:bg-[#3f31b8]"
              >
                {busy ? "Saving..." : "Save Employee Profile"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ================= EMPLOYEE JOB PROFILE & SALARY HISTORY MODAL ================= */}
      {historyEmp && (
        <div role="dialog" aria-modal="true" aria-label="Job Profile and Salary History" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl bg-white rounded-2xl shadow-2xl overflow-hidden text-xs border border-slate-200">
            <div className="bg-[#1c1f2e] text-white px-5 py-3 flex items-center justify-between">
              <span className="font-bold text-sm flex items-center gap-2">
                <History className="h-4 w-4 text-indigo-300" />
                Job Profile &amp; Salary Timeline: {historyEmp.emp_code} — {historyEmp.full_name}
              </span>
              <button type="button" onClick={() => setHistoryEmp(null)} className="text-slate-300 hover:text-white">
                ✕
              </button>
            </div>
            <div className="p-4 max-h-[70vh] overflow-y-auto space-y-2.5">
              {(() => {
                let parsed: EmployeeProfileHistoryItem[] = [];
                try {
                  parsed = JSON.parse(historyEmp.profile_history || "[]") as EmployeeProfileHistoryItem[];
                } catch {
                  parsed = [];
                }
                if (!Array.isArray(parsed) || parsed.length === 0) {
                  return (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-slate-600">
                      Initial Profile: <b>{historyEmp.designation || "Staff"}</b> ({historyEmp.department || "Ops"}) • DOJ{" "}
                      {historyEmp.date_of_joining} • Basic ₹{Number(historyEmp.basic_salary).toLocaleString("en-IN")}. Future edits will appear chronologically here.
                    </div>
                  );
                }
                return parsed.map((h, i) => (
                  <div key={i} className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-wrap justify-between gap-2">
                    <div>
                      <div className="font-bold text-slate-900">
                        Effective {formatDateDdMmYy(h.effectiveFrom)}: {h.designation} ({h.department}) — <span className="text-[#4c3cce]">{h.status}</span>
                      </div>
                      <div className="text-[11px] text-slate-600 mt-0.5">{h.note || "Profile Update"}</div>
                    </div>
                    <div className="text-right font-mono">
                      <div className="font-bold text-emerald-700">Gross: ₹{Number(h.grossSalary || 0).toLocaleString("en-IN")}</div>
                      <div className="text-[10px] text-slate-500">Basic: ₹{Number(h.basicSalary || 0).toLocaleString("en-IN")}</div>
                    </div>
                  </div>
                ));
              })()}
            </div>
            <div className="bg-slate-50 px-5 py-2.5 border-t flex justify-end">
              <button
                type="button"
                onClick={() => setHistoryEmp(null)}
                className="rounded-lg bg-[#1c1f2e] px-4 py-1.5 font-semibold text-white"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      <UniversalReportDrilldownModal
        tenantId={tenantId}
        target={drillTarget}
        onClose={() => setDrillTarget(null)}
      />
    </div>
  );
}
