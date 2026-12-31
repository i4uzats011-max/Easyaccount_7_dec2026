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
  vouchers,
} from "@/db";
import { ensureFeatureLedgers, ensurePayrollSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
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

function getCurrentFyStartIso(): string {
  const now = new Date(Date.now() + 330 * 60_000);
  const sy = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  return `${sy}-04-01`;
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
  dateOfJoining: z.string().min(4).max(20).optional().default(""),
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
  postingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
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

    await ensurePayrollSchemaReady();
    const { searchParams } = new URL(request.url);
    const tenantId = searchParams.get("tenantId") || "";
    const entityId = searchParams.get("entityId") || "";
    const monthKey = searchParams.get("monthKey") || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);

    if (!tenantId || !entityId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entityId)) {
      return NextResponse.json({ error: "Valid tenantId and entityId UUIDs required" }, { status: 400 });
    }

    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (access.permissions.entityId && access.permissions.entityId !== entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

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

    await ensurePayrollSchemaReady();
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }
    const tenantId = String((body as Record<string, unknown>).tenantId || "");
    const entityId = String((body as Record<string, unknown>).entityId || "");
    if (!tenantId || !entityId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entityId)) {
      return NextResponse.json({ error: "Valid tenantId and entityId UUIDs required" }, { status: 400 });
    }

    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (access.permissions.entityId && access.permissions.entityId !== entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }
    if (body?.action === "DELETE_EMPLOYEE" && !access.permissions.canDelete) {
      return NextResponse.json({ error: "RBAC: delete employee permission denied" }, { status: 403 });
    }
    if (body?.action === "SYNC_RULES" && !access.permissions.canPost && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "RBAC: posting/admin permission required to update statutory payroll rules" }, { status: 403 });
    }
    if (body?.action !== "SYNC_RULES" && !access.permissions.canCreate && !access.permissions.canPost) {
      return NextResponse.json({ error: "RBAC: payroll write permission denied" }, { status: 403 });
    }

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
        date_of_joining: d.dateOfJoining.trim() || getCurrentFyStartIso(),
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
      const effectiveFromDate =
        (d.effectiveFrom || "").trim() ||
        d.dateOfJoining ||
        new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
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
          .where(and(eq(employees.id, d.employeeId), eq(employees.tenant_id, d.tenantId), eq(employees.entity_id, d.entityId)))
          .limit(1);
        if (!existingEmp) {
          return NextResponse.json({ error: "Employee not found in this company" }, { status: 404 });
        }
        let prevHist: unknown[] = [];
        try {
          prevHist = JSON.parse(existingEmp.profile_history || "[]") as unknown[];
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
          .where(and(eq(employees.id, d.employeeId), eq(employees.tenant_id, d.tenantId), eq(employees.entity_id, d.entityId)))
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
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(employeeId)) {
        return NextResponse.json({ error: "Valid UUID employeeId required" }, { status: 400 });
      }
      await db
        .delete(employees)
        .where(and(eq(employees.id, employeeId), eq(employees.tenant_id, tenantId), eq(employees.entity_id, entityId)));
      return NextResponse.json({ ok: true });
    }

    if (body?.action === "BULK_IMPORT_EMPLOYEES") {
      const rawRows = Array.isArray(body?.rows) ? body.rows : [];
      if (rawRows.length === 0) {
        return NextResponse.json({ error: "No employee rows provided for bulk import" }, { status: 400 });
      }
      const existingList = await db
        .select({ id: employees.id, emp_code: employees.emp_code })
        .from(employees)
        .where(and(eq(employees.tenant_id, tenantId), eq(employees.entity_id, entityId)));
      const byCode = new Map(existingList.map((e) => [e.emp_code.toUpperCase(), e.id]));
      let createdCount = 0;
      let updatedCount = 0;
      for (const r of rawRows.slice(0, 500)) {
        const empCode = String(r?.empCode || "").trim().toUpperCase().slice(0, 32);
        const fullName = String(r?.fullName || "").trim().slice(0, 120);
        if (!empCode || fullName.length < 2) continue;
        const finiteNonNeg = (v: unknown) => {
          const n = Number(v);
          return Number.isFinite(n) && n >= 0 ? n : 0;
        };
        const rawDoj = String(r?.dateOfJoining || "");
        const dojMatch = rawDoj.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        const validDoj = (() => {
          if (!dojMatch) return false;
          const y = Number(dojMatch[1]), m = Number(dojMatch[2]), day = Number(dojMatch[3]);
          const dt = new Date(Date.UTC(y, m - 1, day));
          return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === day;
        })();
        const vals = {
          tenant_id: tenantId,
          entity_id: entityId,
          emp_code: empCode,
          full_name: fullName,
          pan: String(r?.pan || "").trim().toUpperCase().slice(0, 20),
          uan_number: String(r?.uanNumber || "").replace(/\D/g, "").slice(0, 12),
          esic_ip_number: String(r?.esicIpNumber || "").replace(/\D/g, "").slice(0, 10),
          basic_salary: String(finiteNonNeg(r?.basicSalary)),
          da_salary: String(finiteNonNeg(r?.daSalary)),
          hra: String(finiteNonNeg(r?.hra)),
          conveyance_allowance: String(finiteNonNeg(r?.conveyanceAllowance)),
          special_allowance: String(finiteNonNeg(r?.specialAllowance)),
          date_of_joining: validDoj ? rawDoj : getCurrentFyStartIso(),
          bank_account_no: String(r?.bankAccountNo || "").trim().slice(0, 40),
          bank_ifsc: String(r?.bankIfsc || "").trim().toUpperCase().slice(0, 20),
          department: String(r?.department || "Operations").trim().slice(0, 80) || "Operations",
          designation: String(r?.designation || "Executive").trim().slice(0, 80) || "Executive",
          epf_applicable: typeof r?.epfApplicable === "boolean" ? r.epfApplicable : true,
          epf_cap_15k: true,
          esi_applicable: typeof r?.esiApplicable === "boolean" ? r.esiApplicable : true,
          status: "ACTIVE",
        };
        const exId = byCode.get(empCode);
        if (exId) {
          await db.update(employees).set(vals).where(and(eq(employees.id, exId), eq(employees.tenant_id, tenantId)));
          updatedCount += 1;
        } else {
          const [ins] = await db.insert(employees).values(vals).returning({ id: employees.id });
          if (ins) byCode.set(empCode, ins.id);
          createdCount += 1;
        }
      }
      return NextResponse.json({ ok: true, createdCount, updatedCount });
    }

    if (body?.action === "BULK_ATTENDANCE") {
      const parsed = attendanceSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json({ error: "Invalid attendance payload", issues: parsed.error.issues }, { status: 400 });
      }
      const d = parsed.data;
      const [validEmps, existing] = await Promise.all([
        db
          .select({ id: employees.id })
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
      const validEmpIds = new Set(validEmps.map((e) => e.id));
      const invalidEmp = d.entries.find((e) => !validEmpIds.has(e.employeeId));
      if (invalidEmp) {
        return NextResponse.json(
          { error: `Employee ${invalidEmp.employeeId} does not belong to this company/entity.` },
          { status: 400 }
        );
      }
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
      const [empList, attList, existingMonthRuns] = await Promise.all([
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
        db
          .select({ voucher_id: payrollRuns.voucher_id })
          .from(payrollRuns)
          .where(
            and(
              eq(payrollRuns.tenant_id, d.tenantId),
              eq(payrollRuns.entity_id, d.entityId),
              eq(payrollRuns.month_key, d.monthKey)
            )
          ),
      ]);

      if (d.postVoucher) {
        const priorVoucherId = existingMonthRuns.find((r) => Boolean(r.voucher_id))?.voucher_id;
        if (priorVoucherId) {
          const [priorV] = await db
            .select({ voucher_number: vouchers.voucher_number, status: vouchers.status })
            .from(vouchers)
            .where(and(eq(vouchers.id, priorVoucherId), eq(vouchers.tenant_id, d.tenantId)))
            .limit(1);
          if (priorV && priorV.status === "POSTED") {
            return NextResponse.json(
              {
                error: `Payroll voucher ${priorV.voucher_number} is already POSTED for ${formatMonthLabel(d.monthKey)}. Reverse/cancel it before re-posting, or run with postVoucher: false to refresh payslips/ECR only.`,
              },
              { status: 409 }
            );
          }
        }
      }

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

      const totalGross = Number(computedLines.reduce((s, r) => s + r.grossEarned, 0).toFixed(2));
      const totalEpfEe = Number(computedLines.reduce((s, r) => s + r.epfEmployee, 0).toFixed(2));
      const totalEpfEr = Number(computedLines.reduce((s, r) => s + r.epfEmployerTotal, 0).toFixed(2));
      const totalEpfAdmin = Number(computedLines.reduce((s, r) => s + r.epfAdminCharges, 0).toFixed(2));
      const totalEsiEe = Number(computedLines.reduce((s, r) => s + r.esiEmployee, 0).toFixed(2));
      const totalEsiEr = Number(computedLines.reduce((s, r) => s + r.esiEmployer, 0).toFixed(2));
      const totalPtTds = Number(computedLines.reduce((s, r) => s + r.professionalTax + r.tdsDeducted, 0).toFixed(2));
      let totalNet = Number(computedLines.reduce((s, r) => s + r.netPay, 0).toFixed(2));
      const totalEmployerExpense = Number((totalGross + totalEpfEr + totalEpfAdmin + totalEsiEr).toFixed(2));
      const totalStatutoryPayable = Number(
        (totalEpfEe + totalEpfEr + totalEpfAdmin + totalEsiEe + totalEsiEr + totalPtTds).toFixed(2)
      );
      // Strictly guarantee Debit === Credit to the exact paisa (absorb tiny per-employee rounding drift <= ₹1.00)
      const roundDrift = Number((totalEmployerExpense - (totalNet + totalStatutoryPayable)).toFixed(2));
      if (Math.abs(roundDrift) > 0 && Math.abs(roundDrift) <= 1.0) {
        totalNet = Number((totalNet + roundDrift).toFixed(2));
      } else if (Math.abs(roundDrift) > 1.0) {
        return NextResponse.json(
          {
            error: `Payroll double-entry imbalance detected: Dr (${totalEmployerExpense}) != Cr (${Number(
              (totalNet + totalStatutoryPayable).toFixed(2)
            )}). Review employee statutory overrides.`,
          },
          { status: 400 }
        );
      }

      let postedVoucherId: string | null = null;
      let postedVoucherNo: string | null = null;

      let coaForPost: Array<typeof chartOfAccounts.$inferSelect> = [];
      if (d.postVoucher && totalEmployerExpense > 0) {
        if (!access.permissions.canPost) {
          return NextResponse.json({ error: "RBAC: posting payroll voucher permission denied" }, { status: 403 });
        }
        const postDateCheck = d.postingDate || `${d.monthKey}-${String(monthDays).padStart(2, "0")}`;
        if (flags.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(flags.booksLockedUntil) && postDateCheck <= flags.booksLockedUntil) {
          return NextResponse.json(
            { error: `SAP OB52 Period Lock: Books for ${entity.name} are frozen up to ${flags.booksLockedUntil}. Unlock in Company Setup (OB52) before posting payroll voucher dated ${postDateCheck}.` },
            { status: 403 }
          );
        }
        await ensureFeatureLedgers(d.tenantId, d.entityId, { ...flags, payroll: true });
        coaForPost = await db
          .select()
          .from(chartOfAccounts)
          .where(and(eq(chartOfAccounts.tenant_id, d.tenantId), eq(chartOfAccounts.entity_id, d.entityId)));
      }

      const insertedRuns = await db.transaction(async (tx) => {
        if (d.postVoucher && totalEmployerExpense > 0 && coaForPost.length > 0) {
          const expenseAcc =
            coaForPost.find((a) => a.gl_code === "520100") ||
            coaForPost.find((a) => a.account_group === "EXPENSE" && /salary|payroll|wages/i.test(a.name)) ||
            coaForPost.find((a) => a.account_group === "EXPENSE");
          const salaryPayAcc =
            coaForPost.find((a) => a.gl_code === "220400" && !/\b(tds|tcs)\b/i.test(a.name)) ||
            coaForPost.find((a) => a.account_group === "LIABILITY" && /salary|wages/i.test(a.name) && !/\b(tds|tcs)\b/i.test(a.name)) ||
            coaForPost.find((a) => a.gl_code === "220100" && !/\b(tds|tcs)\b/i.test(a.name)) ||
            coaForPost.find((a) => a.account_group === "LIABILITY" && !/\b(tds|tcs|gst|epf|esi)\b/i.test(a.name));
          const statPayAcc =
            coaForPost.find((a) => a.gl_code === "220200") ||
            coaForPost.find((a) => /\b(epf|esi|pf)\b/i.test(a.name) && a.account_group === "LIABILITY") ||
            salaryPayAcc;

          if (expenseAcc && salaryPayAcc && statPayAcc) {
            const postDate = d.postingDate || `${d.monthKey}-${String(monthDays).padStart(2, "0")}`;
            const suffix = Date.now().toString(36).slice(-4).toUpperCase();
            const voucherNumber = `PAY-${d.monthKey.replace("-", "")}-${suffix}`;

            const [vInserted] = await tx
              .insert(vouchers)
              .values({
                tenant_id: d.tenantId,
                entity_id: d.entityId,
                voucher_number: voucherNumber,
                voucher_type: "PAYROLL",
                posting_date: postDate,
                effective_date: postDate,
                narration: `Monthly Payroll & Statutory EPF/ESI Provision for ${monthLabel} (${computedLines.length} employees)${
                  roundDrift !== 0 ? ` [Round-off: ${roundDrift > 0 ? "+" : ""}${roundDrift.toFixed(2)}]` : ""
                }`,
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

            await tx.insert(journalLines).values([
              {
                voucher_id: vInserted.id,
                tenant_id: d.tenantId,
                entity_id: d.entityId,
                account_id: expenseAcc.id,
                line_no: 1,
                debit: totalEmployerExpense.toFixed(2),
                credit: "0.00",
                item_description: `Salary + Employer EPF/ESIC (${monthLabel})`,
                description: `Salary Expense + Employer EPF (Rs.${totalEpfEr + totalEpfAdmin}) + ESI (Rs.${totalEsiEr})`,
              },
              {
                voucher_id: vInserted.id,
                tenant_id: d.tenantId,
                entity_id: d.entityId,
                account_id: salaryPayAcc.id,
                line_no: 2,
                debit: "0.00",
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
                debit: "0.00",
                credit: totalStatutoryPayable.toFixed(2),
                item_description: `EPF + ESIC + PT + TDS Statutory Payable (${monthLabel})`,
                description: `EPF EE/ER Rs.${totalEpfEe + totalEpfEr + totalEpfAdmin} | ESIC EE/ER Rs.${totalEsiEe + totalEsiEr} | PT/TDS Rs.${totalPtTds}`,
              },
            ]);
          }
        }

        // Remove prior run rows for same entity & monthKey so re-runs stay idempotent & atomic
        await tx
          .delete(payrollRuns)
          .where(
            and(
              eq(payrollRuns.tenant_id, d.tenantId),
              eq(payrollRuns.entity_id, d.entityId),
              eq(payrollRuns.month_key, d.monthKey)
            )
          );

        return tx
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
      });

      const empMap = new Map(activeEmps.map((e) => [e.id, e]));
      if (postedVoucherId) {
        await appendTamperEvidentAuditLog({
          tenantId,
          actorUserId: user.id,
          actorEmail: user.email,
          action: "PAYROLL_VOUCHER_POSTED",
          resourceType: "voucher",
          resourceId: postedVoucherId,
          summary: `Posted ${monthLabel} payroll ${postedVoucherNo} (${computedLines.length} employee(s))`,
        });
      }
      return NextResponse.json({
        ok: true,
        monthKey: d.monthKey,
        monthLabel,
        voucherId: postedVoucherId,
        voucherNumber: postedVoucherNo,
        payrollRuns: insertedRuns,
        computedLines,
        ecrText: generateEpfoEcrText(computedLines, flags.payrollConfig),
        esicCsv: generateEsicMcCsv(computedLines, empMap),
      });
    }

    if (body?.action === "SYNC_RULES") {
      const rawCfg = (body?.payrollConfig && typeof body.payrollConfig === "object" && !Array.isArray(body.payrollConfig)
        ? body.payrollConfig
        : {}) as Record<string, unknown>;
      const numClamp = (v: unknown, min: number, max: number) =>
        typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined;
      const sanitizedCfg: Record<string, unknown> = {};
      if (typeof rawCfg.epfEstablishmentCode === "string") sanitizedCfg.epfEstablishmentCode = rawCfg.epfEstablishmentCode.trim().slice(0, 40);
      if (typeof rawCfg.esicEmployerCode === "string") sanitizedCfg.esicEmployerCode = rawCfg.esicEmployerCode.trim().slice(0, 40);
      if (typeof rawCfg.ruleVersion === "string") sanitizedCfg.ruleVersion = rawCfg.ruleVersion.trim().slice(0, 120);
      for (const [k, min, max] of [
        ["pfWageCeiling", 0, 1_000_000],
        ["epfEeRate", 0, 50],
        ["epsErRate", 0, 50],
        ["epfAdminRate", 0, 10],
        ["epfEdliRate", 0, 10],
        ["esiWageCeiling", 0, 1_000_000],
        ["esiEeRate", 0, 20],
        ["esiErRate", 0, 20],
        ["epfDueDay", 1, 31],
        ["esiDueDay", 1, 31],
      ] as const) {
        const val = numClamp(rawCfg[k], min, max);
        if (val !== undefined) sanitizedCfg[k] = val;
      }
      if (
        typeof body?.enablePayroll === "boolean" &&
        body.enablePayroll !== flags.payroll &&
        access.role !== "MASTER_ADMIN"
      ) {
        return NextResponse.json(
          { error: "RBAC: Only Main User (Master Admin) can enable or disable the Payroll module." },
          { status: 403 }
        );
      }
      const nextFlags = {
        ...flags,
        payroll:
          access.role === "MASTER_ADMIN" && typeof body?.enablePayroll === "boolean"
            ? body.enablePayroll
            : flags.payroll,
        payrollConfig: {
          ...mergeStatutoryConfig(flags.payrollConfig),
          ...sanitizedCfg,
          lastRuleSyncAt: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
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
