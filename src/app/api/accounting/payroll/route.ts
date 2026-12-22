import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  attendanceLogs,
  chartOfAccounts,
  db,
  employees,
  entities,
  journalLines,
  payrollRuns,
  pool,
  vouchers,
} from "@/db";
import { ensureFeatureLedgers, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";
import {
  computeEmployeeSalaryBreakdown,
  formatMonthLabel,
  generateEpfoEcrText,
  generateEsicMcCsv,
  getDaysInMonth,
  mergeStatutoryConfig,
  STATUTORY_PAYROLL_RULEBOOK,
} from "@/lib/payroll-statutory";

let payrollSchemaReady = false;
async function ensurePayrollTables() {
  if (payrollSchemaReady) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS employees (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
      emp_code text NOT NULL,
      full_name text NOT NULL,
      father_or_spouse_name text NOT NULL DEFAULT '',
      relationship_type text NOT NULL DEFAULT 'FATHER',
      date_of_birth text NOT NULL DEFAULT '',
      gender text NOT NULL DEFAULT 'M',
      marital_status text NOT NULL DEFAULT 'SINGLE',
      date_of_joining text NOT NULL DEFAULT '2026-04-01',
      date_of_exit text NOT NULL DEFAULT '',
      exit_reason text NOT NULL DEFAULT '',
      designation text NOT NULL DEFAULT '',
      department text NOT NULL DEFAULT 'Operations',
      phone text NOT NULL DEFAULT '',
      email text NOT NULL DEFAULT '',
      pan text NOT NULL DEFAULT '',
      aadhaar_number text NOT NULL DEFAULT '',
      uan_number text NOT NULL DEFAULT '',
      previous_pf_member_id text NOT NULL DEFAULT '',
      esic_ip_number text NOT NULL DEFAULT '',
      esic_dispensary text NOT NULL DEFAULT '',
      nominee_name text NOT NULL DEFAULT '',
      nominee_relation text NOT NULL DEFAULT '',
      international_worker boolean NOT NULL DEFAULT false,
      bank_name text NOT NULL DEFAULT '',
      bank_account_no text NOT NULL DEFAULT '',
      bank_ifsc text NOT NULL DEFAULT '',
      basic_salary numeric(14,2) NOT NULL DEFAULT 15000,
      da_salary numeric(14,2) NOT NULL DEFAULT 0,
      hra numeric(14,2) NOT NULL DEFAULT 0,
      conveyance_allowance numeric(14,2) NOT NULL DEFAULT 0,
      special_allowance numeric(14,2) NOT NULL DEFAULT 0,
      epf_applicable boolean NOT NULL DEFAULT true,
      epf_cap_15k boolean NOT NULL DEFAULT true,
      esi_applicable boolean NOT NULL DEFAULT true,
      pt_applicable boolean NOT NULL DEFAULT false,
      pt_amount numeric(10,2) NOT NULL DEFAULT 0,
      tds_monthly numeric(12,2) NOT NULL DEFAULT 0,
      status text NOT NULL DEFAULT 'ACTIVE',
      profile_history text NOT NULL DEFAULT '[]',
      created_at timestamptz NOT NULL DEFAULT now()
    );

    ALTER TABLE employees ADD COLUMN IF NOT EXISTS profile_history text NOT NULL DEFAULT '[]';

    CREATE TABLE IF NOT EXISTS attendance_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
      employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      attendance_date text NOT NULL,
      month_key text NOT NULL,
      status text NOT NULL DEFAULT 'PRESENT',
      overtime_hours numeric(6,2) NOT NULL DEFAULT 0,
      remarks text NOT NULL DEFAULT '',
      created_at timestamptz NOT NULL DEFAULT now()
    );

    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS employee_id uuid REFERENCES employees(id) ON DELETE SET NULL;
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS month_key text NOT NULL DEFAULT '';
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS esic_ip_number text DEFAULT '';
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS working_days numeric(6,2) NOT NULL DEFAULT 30;
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS paid_days numeric(6,2) NOT NULL DEFAULT 30;
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS ncp_days numeric(6,2) NOT NULL DEFAULT 0;
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS basic_earned numeric(14,2) NOT NULL DEFAULT 0;
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS hra_earned numeric(14,2) NOT NULL DEFAULT 0;
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS other_earned numeric(14,2) NOT NULL DEFAULT 0;
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS overtime_pay numeric(14,2) NOT NULL DEFAULT 0;
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS eps_employer numeric(14,2) NOT NULL DEFAULT 0;
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS epf_admin_charges numeric(14,2) NOT NULL DEFAULT 0;
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS professional_tax numeric(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS tds_deducted numeric(12,2) NOT NULL DEFAULT 0;
    ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS challan_status text NOT NULL DEFAULT 'POSTED';
  `);
  payrollSchemaReady = true;
}

const employeeUpsertSchema = z.object({
  action: z.literal("UPSERT_EMPLOYEE"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  employeeId: z.string().uuid().optional(),
  empCode: z.string().min(1).max(32),
  fullName: z.string().min(2).max(120),
  fatherOrSpouseName: z.string().max(120).optional().default(""),
  relationshipType: z.enum(["FATHER", "HUSBAND"]).optional().default("FATHER"),
  dateOfBirth: z.string().max(20).optional().default(""),
  gender: z.enum(["M", "F", "T"]).optional().default("M"),
  maritalStatus: z.enum(["SINGLE", "MARRIED"]).optional().default("SINGLE"),
  dateOfJoining: z.string().min(4).max(20).optional().default("2026-04-01"),
  dateOfExit: z.string().max(20).optional().default(""),
  exitReason: z.string().max(120).optional().default(""),
  designation: z.string().max(80).optional().default(""),
  department: z.string().max(80).optional().default("Operations"),
  phone: z.string().max(30).optional().default(""),
  email: z.string().max(120).optional().default(""),
  pan: z.string().max(20).optional().default(""),
  aadhaarNumber: z.string().max(20).optional().default(""),
  uanNumber: z.string().max(20).optional().default(""),
  previousPfMemberId: z.string().max(40).optional().default(""),
  esicIpNumber: z.string().max(20).optional().default(""),
  esicDispensary: z.string().max(120).optional().default(""),
  nomineeName: z.string().max(120).optional().default(""),
  nomineeRelation: z.string().max(60).optional().default(""),
  internationalWorker: z.boolean().optional().default(false),
  bankName: z.string().max(100).optional().default(""),
  bankAccountNo: z.string().max(40).optional().default(""),
  bankIfsc: z.string().max(20).optional().default(""),
  basicSalary: z.number().min(0).default(15000),
  daSalary: z.number().min(0).optional().default(0),
  hra: z.number().min(0).optional().default(0),
  conveyanceAllowance: z.number().min(0).optional().default(0),
  specialAllowance: z.number().min(0).optional().default(0),
  epfApplicable: z.boolean().optional().default(true),
  epfCap15k: z.boolean().optional().default(true),
  esiApplicable: z.boolean().optional().default(true),
  ptApplicable: z.boolean().optional().default(false),
  ptAmount: z.number().min(0).optional().default(0),
  tdsMonthly: z.number().min(0).optional().default(0),
  status: z.enum(["ACTIVE", "INACTIVE", "RESIGNED"]).optional().default("ACTIVE"),
  effectiveFrom: z.string().max(32).optional(),
  changeNote: z.string().max(200).optional(),
});

const attendanceSchema = z.object({
  action: z.literal("BULK_ATTENDANCE"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  monthKey: z.string().regex(/^\d{4}-\d{2}$/),
  entries: z.array(
    z.object({
      employeeId: z.string().uuid(),
      attendanceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      status: z.enum(["PRESENT", "HALF_DAY", "ABSENT", "PAID_LEAVE", "WEEK_OFF", "HOLIDAY", "LOP"]),
      overtimeHours: z.number().min(0).max(24).optional().default(0),
      remarks: z.string().max(120).optional().default(""),
    })
  ),
});

const runPayrollSchema = z.object({
  action: z.literal("RUN_PAYROLL"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  monthKey: z.string().regex(/^\d{4}-\d{2}$/),
  postingDate: z.string().optional(),
  postVoucher: z.boolean().optional().default(true),
  overrides: z
    .array(
      z.object({
        employeeId: z.string().uuid(),
        paidDays: z.number().min(0).max(31),
        overtimeHours: z.number().min(0).max(200).optional().default(0),
      })
    )
    .optional(),
});

export async function GET(request: Request) {
  try {
    const user = await requireSessionUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    await ensurePayrollTables();
    const { searchParams } = new URL(request.url);
    const tenantId = searchParams.get("tenantId") || "";
    const entityId = searchParams.get("entityId") || "";
    const monthKey = searchParams.get("monthKey") || new Date().toISOString().slice(0, 7);

    if (!tenantId || !entityId) {
      return NextResponse.json({ error: "tenantId and entityId required" }, { status: 400 });
    }

    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const [entity] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (!entity) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

    const flags = parseEntityFeatures(entity.feature_flags, entity.is_gst_registered);
    const statutoryConfig = mergeStatutoryConfig(flags.payrollConfig);

    const [empList, attList, runList] = await Promise.all([
      db
        .select()
        .from(employees)
        .where(and(eq(employees.tenant_id, tenantId), eq(employees.entity_id, entityId)))
        .orderBy(desc(employees.created_at)),
      db
        .select()
        .from(attendanceLogs)
        .where(
          and(
            eq(attendanceLogs.tenant_id, tenantId),
            eq(attendanceLogs.entity_id, entityId),
            eq(attendanceLogs.month_key, monthKey)
          )
        ),
      db
        .select()
        .from(payrollRuns)
        .where(and(eq(payrollRuns.tenant_id, tenantId), eq(payrollRuns.entity_id, entityId)))
        .orderBy(desc(payrollRuns.created_at))
        .limit(120),
    ]);

    return NextResponse.json({
      ok: true,
      enabled: flags.payroll === true,
      monthKey,
      monthLabel: formatMonthLabel(monthKey),
      workingDays: getDaysInMonth(monthKey),
      statutoryConfig,
      rulebook: STATUTORY_PAYROLL_RULEBOOK,
      employees: empList,
      attendanceLogs: attList,
      payrollRuns: runList,
    });
  } catch (err) {
    console.error("[payroll GET error]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load payroll data" },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireSessionUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    await ensurePayrollTables();
    const body = await request.json();
    const tenantId = String(body?.tenantId || "");
    const entityId = String(body?.entityId || "");
    if (!tenantId || !entityId) {
      return NextResponse.json({ error: "tenantId and entityId required" }, { status: 400 });
    }

    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const [entity] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (!entity) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

    const flags = parseEntityFeatures(entity.feature_flags, entity.is_gst_registered);
    if (!flags.payroll && body?.action !== "SYNC_RULES") {
      return NextResponse.json(
        { error: "Payroll & HR module is OFF for this company. Turn ON Payroll (EPF/ESI) in F11 Features first." },
        { status: 400 }
      );
    }

    if (body?.action === "UPSERT_EMPLOYEE") {
      const parsed = employeeUpsertSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: "Invalid employee payload", issues: parsed.error.issues }, { status: 400 });
      }
      const d = parsed.data;
      const values = {
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        emp_code: d.empCode.trim().toUpperCase(),
        full_name: d.fullName.trim(),
        father_or_spouse_name: d.fatherOrSpouseName.trim(),
        relationship_type: d.relationshipType,
        date_of_birth: d.dateOfBirth.trim(),
        gender: d.gender,
        marital_status: d.maritalStatus,
        date_of_joining: d.dateOfJoining.trim() || "2026-04-01",
        date_of_exit: d.dateOfExit.trim(),
        exit_reason: d.exitReason.trim(),
        designation: d.designation.trim(),
        department: d.department.trim() || "Operations",
        phone: d.phone.trim(),
        email: d.email.trim(),
        pan: d.pan.trim().toUpperCase(),
        aadhaar_number: d.aadhaarNumber.replace(/\s+/g, ""),
        uan_number: d.uanNumber.replace(/\D/g, "").slice(0, 12),
        previous_pf_member_id: d.previousPfMemberId.trim().toUpperCase(),
        esic_ip_number: d.esicIpNumber.replace(/\D/g, "").slice(0, 10),
        esic_dispensary: d.esicDispensary.trim(),
        nominee_name: d.nomineeName.trim(),
        nominee_relation: d.nomineeRelation.trim(),
        international_worker: d.internationalWorker,
        bank_name: d.bankName.trim(),
        bank_account_no: d.bankAccountNo.trim(),
        bank_ifsc: d.bankIfsc.trim().toUpperCase(),
        basic_salary: String(d.basicSalary),
        da_salary: String(d.daSalary),
        hra: String(d.hra),
        conveyance_allowance: String(d.conveyanceAllowance),
        special_allowance: String(d.specialAllowance),
        epf_applicable: d.epfApplicable,
        epf_cap_15k: d.epfCap15k,
        esi_applicable: d.esiApplicable,
        pt_applicable: d.ptApplicable,
        pt_amount: String(d.ptAmount),
        tds_monthly: String(d.tdsMonthly),
        status: d.status,
      };

      const grossNum =
        d.basicSalary +
        (d.daSalary || 0) +
        (d.hra || 0) +
        (d.conveyanceAllowance || 0) +
        (d.specialAllowance || 0);
      const effectiveFromDate = (d.effectiveFrom || "").trim() || d.dateOfJoining || new Date().toISOString().slice(0, 10);
      const newHistEntry = {
        effectiveFrom: effectiveFromDate,
        changedAt: new Date().toISOString(),
        designation: d.designation.trim() || "Staff",
        department: d.department.trim() || "Operations",
        basicSalary: d.basicSalary,
        grossSalary: grossNum,
        uanNumber: values.uan_number,
        esicIpNumber: values.esic_ip_number,
        epfApplicable: d.epfApplicable,
        esiApplicable: d.esiApplicable,
        status: d.status,
        note: (d.changeNote || "").trim() || (d.employeeId ? "Profile / Salary Revision" : "Initial Joining Profile"),
      };

      let saved;
      if (d.employeeId) {
        const [existingEmp] = await db
          .select()
          .from(employees)
          .where(and(eq(employees.id, d.employeeId), eq(employees.tenant_id, d.tenantId)))
          .limit(1);
        let prevHist: unknown[] = [];
        try {
          prevHist = JSON.parse(existingEmp?.profile_history || "[]") as unknown[];
          if (!Array.isArray(prevHist)) prevHist = [];
        } catch {
          prevHist = [];
        }
        const [updated] = await db
          .update(employees)
          .set({
            ...values,
            profile_history: JSON.stringify([newHistEntry, ...prevHist].slice(0, 40)),
          })
          .where(and(eq(employees.id, d.employeeId), eq(employees.tenant_id, d.tenantId)))
          .returning();
        saved = updated;
      } else {
        const [inserted] = await db
          .insert(employees)
          .values({
            ...values,
            profile_history: JSON.stringify([newHistEntry]),
          })
          .returning();
        saved = inserted;
      }
      return NextResponse.json({ ok: true, employee: saved });
    }

    if (body?.action === "DELETE_EMPLOYEE") {
      const employeeId = String(body.employeeId || "");
      if (!employeeId) return NextResponse.json({ error: "employeeId required" }, { status: 400 });
      await db
        .delete(employees)
        .where(and(eq(employees.id, employeeId), eq(employees.tenant_id, tenantId), eq(employees.entity_id, entityId)));
      return NextResponse.json({ ok: true });
    }

    if (body?.action === "BULK_ATTENDANCE") {
      const parsed = attendanceSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: "Invalid attendance payload", issues: parsed.error.issues }, { status: 400 });
      }
      const d = parsed.data;
      const existing = await db
        .select()
        .from(attendanceLogs)
        .where(
          and(
            eq(attendanceLogs.tenant_id, d.tenantId),
            eq(attendanceLogs.entity_id, d.entityId),
            eq(attendanceLogs.month_key, d.monthKey)
          )
        );
      const byKey = new Map<string, string>();
      for (const row of existing) {
        byKey.set(`${row.employee_id}::${row.attendance_date}`, row.id);
      }

      for (const entry of d.entries) {
        const key = `${entry.employeeId}::${entry.attendanceDate}`;
        const existingId = byKey.get(key);
        if (existingId) {
          await db
            .update(attendanceLogs)
            .set({
              status: entry.status,
              overtime_hours: String(entry.overtimeHours || 0),
              remarks: entry.remarks || "",
            })
            .where(eq(attendanceLogs.id, existingId));
        } else {
          await db.insert(attendanceLogs).values({
            tenant_id: d.tenantId,
            entity_id: d.entityId,
            employee_id: entry.employeeId,
            attendance_date: entry.attendanceDate,
            month_key: d.monthKey,
            status: entry.status,
            overtime_hours: String(entry.overtimeHours || 0),
            remarks: entry.remarks || "",
          });
        }
      }
      return NextResponse.json({ ok: true, count: d.entries.length });
    }

    if (body?.action === "RUN_PAYROLL") {
      const parsed = runPayrollSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: "Invalid payroll run payload", issues: parsed.error.issues }, { status: 400 });
      }
      const d = parsed.data;
      const [empList, attList] = await Promise.all([
        db
          .select()
          .from(employees)
          .where(and(eq(employees.tenant_id, d.tenantId), eq(employees.entity_id, d.entityId))),
        db
          .select()
          .from(attendanceLogs)
          .where(
            and(
              eq(attendanceLogs.tenant_id, d.tenantId),
              eq(attendanceLogs.entity_id, d.entityId),
              eq(attendanceLogs.month_key, d.monthKey)
            )
          ),
      ]);

      const activeEmps = empList.filter((e) => e.status === "ACTIVE");
      if (activeEmps.length === 0) {
        return NextResponse.json({ error: "No ACTIVE employees found to run payroll." }, { status: 400 });
      }

      const monthDays = getDaysInMonth(d.monthKey);
      const overrideMap = new Map((d.overrides || []).map((o) => [o.employeeId, o]));
      const cfg = mergeStatutoryConfig(flags.payrollConfig);
      const monthLabel = formatMonthLabel(d.monthKey);

      const computedLines = activeEmps.map((emp) => {
        const empAtt = attList.filter((a) => a.employee_id === emp.id);
        const ov = overrideMap.get(emp.id);
        let paidDays = monthDays;
        let otHours = 0;

        if (ov) {
          paidDays = ov.paidDays;
          otHours = ov.overtimeHours || 0;
        } else if (empAtt.length > 0) {
          let lopOrAbsent = 0;
          for (const a of empAtt) {
            if (a.status === "ABSENT" || a.status === "LOP") lopOrAbsent += 1;
            else if (a.status === "HALF_DAY") lopOrAbsent += 0.5;
            otHours += Number(a.overtime_hours || 0);
          }
          paidDays = Math.max(0, monthDays - lopOrAbsent);
        }

        return computeEmployeeSalaryBreakdown(emp, {
          monthKey: d.monthKey,
          paidDays,
          overtimeHours: otHours,
          config: cfg,
        });
      });

      const totalGross = computedLines.reduce((s, r) => s + r.grossEarned, 0);
      const totalEpfEe = computedLines.reduce((s, r) => s + r.epfEmployee, 0);
      const totalEpfEr = computedLines.reduce((s, r) => s + r.epfEmployerTotal, 0);
      const totalEpfAdmin = computedLines.reduce((s, r) => s + r.epfAdminCharges, 0);
      const totalEsiEe = computedLines.reduce((s, r) => s + r.esiEmployee, 0);
      const totalEsiEr = computedLines.reduce((s, r) => s + r.esiEmployer, 0);
      const totalPtTds = computedLines.reduce((s, r) => s + r.professionalTax + r.tdsDeducted, 0);
      const totalNet = computedLines.reduce((s, r) => s + r.netPay, 0);
      const totalEmployerExpense = totalGross + totalEpfEr + totalEpfAdmin + totalEsiEr;
      const totalStatutoryPayable = totalEpfEe + totalEpfEr + totalEpfAdmin + totalEsiEe + totalEsiEr + totalPtTds;

      let postedVoucherId: string | null = null;
      let postedVoucherNo: string | null = null;

      if (d.postVoucher && totalEmployerExpense > 0) {
        await ensureFeatureLedgers(d.tenantId, d.entityId, { ...flags, payroll: true });
        const coa = await db
          .select()
          .from(chartOfAccounts)
          .where(and(eq(chartOfAccounts.tenant_id, d.tenantId), eq(chartOfAccounts.entity_id, d.entityId)));

        const expenseAcc =
          coa.find((a) => a.gl_code === "520100") ||
          coa.find((a) => a.account_group === "EXPENSE");
        const salaryPayAcc =
          coa.find((a) => a.gl_code === "220100") ||
          coa.find((a) => a.name.toLowerCase().includes("salary") && a.account_group === "LIABILITY") ||
          coa.find((a) => a.account_group === "LIABILITY");
        const statPayAcc =
          coa.find((a) => a.gl_code === "220200") ||
          coa.find((a) => a.name.toLowerCase().includes("epf")) ||
          salaryPayAcc;

        if (expenseAcc && salaryPayAcc && statPayAcc) {
          const postDate = d.postingDate || `${d.monthKey}-${String(monthDays).padStart(2, "0")}`;
          const voucherNumber = `PAY-${d.monthKey.replace("-", "")}-${String(Math.floor(100 + Math.random() * 900))}`;

          const [vInserted] = await db
            .insert(vouchers)
            .values({
              tenant_id: d.tenantId,
              entity_id: d.entityId,
              voucher_number: voucherNumber,
              voucher_type: "PAYROLL",
              posting_date: postDate,
              effective_date: postDate,
              narration: `Monthly Payroll & Statutory EPF/ESI Provision for ${monthLabel} (${computedLines.length} employees)`,
              party_name: `Payroll Staff (${monthLabel})`,
              taxable_amount: totalEmployerExpense.toFixed(2),
              gst_amount: "0",
              tds_amount: computedLines.reduce((s, r) => s + r.tdsDeducted, 0).toFixed(2),
              total_amount: totalEmployerExpense.toFixed(2),
              status: "POSTED",
              created_by: user.id,
            })
            .returning();

          postedVoucherId = vInserted.id;
          postedVoucherNo = vInserted.voucher_number;

          await db.insert(journalLines).values([
            {
              voucher_id: vInserted.id,
              tenant_id: d.tenantId,
              entity_id: d.entityId,
              account_id: expenseAcc.id,
              line_no: 1,
              debit: totalEmployerExpense.toFixed(2),
              credit: "0",
              item_description: `Salary + Employer EPF/ESIC (${monthLabel})`,
              description: `Salary Expense + Employer EPF (Rs.${totalEpfEr + totalEpfAdmin}) + ESI (Rs.${totalEsiEr})`,
            },
            {
              voucher_id: vInserted.id,
              tenant_id: d.tenantId,
              entity_id: d.entityId,
              account_id: salaryPayAcc.id,
              line_no: 2,
              debit: "0",
              credit: totalNet.toFixed(2),
              item_description: `Net Salary Payable (${monthLabel})`,
              description: `Net Take-Home Payable for ${computedLines.length} staff`,
            },
            {
              voucher_id: vInserted.id,
              tenant_id: d.tenantId,
              entity_id: d.entityId,
              account_id: statPayAcc.id,
              line_no: 3,
              debit: "0",
              credit: totalStatutoryPayable.toFixed(2),
              item_description: `EPF + ESIC + PT + TDS Statutory Payable (${monthLabel})`,
              description: `EPF EE/ER Rs.${totalEpfEe + totalEpfEr + totalEpfAdmin} | ESIC EE/ER Rs.${totalEsiEe + totalEsiEr} | PT/TDS Rs.${totalPtTds}`,
            },
          ]);
        }
      }

      // Remove prior run rows for same entity & monthKey so re-runs stay idempotent & clean
      await db
        .delete(payrollRuns)
        .where(
          and(
            eq(payrollRuns.tenant_id, d.tenantId),
            eq(payrollRuns.entity_id, d.entityId),
            eq(payrollRuns.month_key, d.monthKey)
          )
        );

      const insertedRuns = await db
        .insert(payrollRuns)
        .values(
          computedLines.map((line) => ({
            tenant_id: d.tenantId,
            entity_id: d.entityId,
            employee_id: line.employeeId,
            month_label: monthLabel,
            month_key: d.monthKey,
            employee_name: line.employeeName,
            uan_number: line.uanNumber,
            esic_ip_number: line.esicIpNumber,
            working_days: String(line.workingDays),
            paid_days: String(line.paidDays),
            ncp_days: String(line.ncpDays),
            basic_earned: line.basicEarned.toFixed(2),
            hra_earned: line.hraEarned.toFixed(2),
            other_earned: line.otherEarned.toFixed(2),
            overtime_pay: line.overtimePay.toFixed(2),
            gross_salary: line.grossEarned.toFixed(2),
            epf_employee: line.epfEmployee.toFixed(2),
            epf_employer: line.epfEmployerTotal.toFixed(2),
            eps_employer: line.epsEmployer.toFixed(2),
            epf_admin_charges: line.epfAdminCharges.toFixed(2),
            esi_employee: line.esiEmployee.toFixed(2),
            esi_employer: line.esiEmployer.toFixed(2),
            professional_tax: line.professionalTax.toFixed(2),
            tds_deducted: line.tdsDeducted.toFixed(2),
            net_pay: line.netPay.toFixed(2),
            challan_status: "ECR_READY",
            voucher_id: postedVoucherId,
          }))
        )
        .returning();

      const empMap = new Map(activeEmps.map((e) => [e.id, e]));
      return NextResponse.json({
        ok: true,
        monthKey: d.monthKey,
        monthLabel,
        voucherId: postedVoucherId,
        voucherNumber: postedVoucherNo,
        payrollRuns: insertedRuns,
        computedLines,
        ecrText: generateEpfoEcrText(computedLines),
        esicCsv: generateEsicMcCsv(computedLines, empMap),
      });
    }

    if (body?.action === "SYNC_RULES") {
      const incomingCfg = body?.payrollConfig || {};
      const nextFlags = {
        ...flags,
        payroll: typeof body?.enablePayroll === "boolean" ? body.enablePayroll : flags.payroll,
        payrollConfig: {
          ...mergeStatutoryConfig(flags.payrollConfig),
          ...incomingCfg,
          lastRuleSyncAt: new Date().toISOString().slice(0, 10),
        },
      };
      await db
        .update(entities)
        .set({ feature_flags: JSON.stringify(nextFlags) })
        .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)));
      if (nextFlags.payroll) {
        await ensureFeatureLedgers(tenantId, entityId, nextFlags);
      }
      return NextResponse.json({
        ok: true,
        payrollConfig: nextFlags.payrollConfig,
        rulebook: STATUTORY_PAYROLL_RULEBOOK,
      });
    }

    return NextResponse.json({ error: "Unsupported payroll action" }, { status: 400 });
  } catch (err) {
    console.error("[payroll POST error]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Payroll operation failed" },
      { status: 500 }
    );
  }
}
