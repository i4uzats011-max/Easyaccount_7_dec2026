import { NextResponse } from "next/server";
import { and, eq, gte, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";
import {
  chartOfAccounts,
  db,
  entities,
  journalLines,
  payrollRuns,
  tdsChallans,
  vouchers,
} from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";

const journalLineSchema = z.object({
  accountId: z.string().uuid(),
  costCenterId: z.string().uuid().nullable().optional(),
  debit: z.number().min(0),
  credit: z.number().min(0),
  hsnCode: z.string().max(12).optional().default(""),
  gstRate: z.number().min(0).max(28).optional().default(0),
  isRcm: z.boolean().optional().default(false),
  itemDescription: z.string().max(500).optional().default(""),
  description: z.string().max(240).optional().default(""),
});

const createVoucherSchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  counterpartyEntityId: z.string().uuid().nullable().optional(),
  voucherType: z.enum([
    "SALES",
    "PURCHASE",
    "BANK",
    "JOURNAL",
    "EXPENSE",
    "INTER_BRANCH",
    "PAYROLL",
    "MANUFACTURING",
  ]),
  postingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  effectiveDate: z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2})?$/)
    .optional()
    .default(""),
  supplierInvoiceNo: z.string().max(64).optional().default(""),
  supplierInvoiceDate: z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2})?$/)
    .optional()
    .default(""),
  narration: z.string().max(400).optional().default(""),
  partyName: z.string().max(160).optional().default(""),
  partyGstin: z.string().max(20).optional().default(""),
  taxableAmount: z.number().min(0).default(0),
  gstAmount: z.number().min(0).default(0),
  tdsAmount: z.number().min(0).default(0),
  tdsSection: z.string().max(12).optional(),
  partyPan: z.string().max(12).optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional().default(0),
  voucherPrefix: z.string().max(24).optional(),
  voucherNumber: z.string().max(48).optional(),
  generateEwayBill: z.boolean().optional().default(false),
  fromPincode: z.string().max(12).optional().default(""),
  toPincode: z.string().max(12).optional().default(""),
  distanceKm: z.number().int().min(0).max(50000).nullable().optional(),
  payrollEmployee: z
    .object({
      employeeName: z.string().min(1),
      uanNumber: z.string().optional().default(""),
      monthLabel: z.string().min(4),
      grossSalary: z.number().positive(),
    })
    .optional(),
  lines: z.array(journalLineSchema).min(2),
});

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = createVoucherSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "Permission denied for voucher creation" }, { status: 403 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== d.entityId) {
    return NextResponse.json({ error: "User restricted to another branch" }, { status: 403 });
  }

  const totalDebit = Number(d.lines.reduce((s, l) => s + l.debit, 0).toFixed(2));
  const totalCredit = Number(d.lines.reduce((s, l) => s + l.credit, 0).toFixed(2));
  if (totalDebit <= 0 || Math.abs(totalDebit - totalCredit) > 0.009) {
    return NextResponse.json(
      { error: `Double-entry imbalance: Debit (${totalDebit}) must equal Credit (${totalCredit})` },
      { status: 400 }
    );
  }

  const [entity] = await db
    .select()
    .from(entities)
    .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)))
    .limit(1);
  if (!entity) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

  if (!entity.is_gst_registered && d.gstAmount > 0) {
    return NextResponse.json(
      { error: "Non-GST entity cannot post GST tax amounts" },
      { status: 400 }
    );
  }

  const fyStart = entity.financial_year_start || `${d.postingDate.slice(0, 4)}-04-01`;
  const fyEnd = entity.financial_year_end || `${Number(d.postingDate.slice(0, 4)) + 1}-03-31`;
  const inFyWindow =
    d.postingDate >= fyStart && d.postingDate <= fyEnd
      ? { start: fyStart, end: fyEnd }
      : (() => {
          const dt = new Date(`${d.postingDate}T00:00:00Z`);
          const yr = dt.getUTCMonth() >= 3 ? dt.getUTCFullYear() : dt.getUTCFullYear() - 1;
          return { start: `${yr}-04-01`, end: `${yr + 1}-03-31` };
        })();

  const cleanSupplierBillNo = (d.supplierInvoiceNo ?? "").trim();
  if (
    (d.voucherType === "PURCHASE" || d.voucherType === "EXPENSE") &&
    cleanSupplierBillNo &&
    d.partyName.trim()
  ) {
    const fyPurchaseRows = await db
      .select({
        id: vouchers.id,
        voucher_number: vouchers.voucher_number,
        party_name: vouchers.party_name,
        supplier_invoice_no: vouchers.supplier_invoice_no,
        posting_date: vouchers.posting_date,
      })
      .from(vouchers)
      .where(
        and(
          eq(vouchers.tenant_id, d.tenantId),
          eq(vouchers.entity_id, d.entityId),
          gte(vouchers.posting_date, inFyWindow.start),
          lte(vouchers.posting_date, inFyWindow.end)
        )
      );
    const normalizedBill = cleanSupplierBillNo.toLowerCase();
    const normalizedParty = d.partyName.trim().toLowerCase();
    const dupBill = fyPurchaseRows.find(
      (r) =>
        (r.party_name || "").trim().toLowerCase() === normalizedParty &&
        (r.supplier_invoice_no || "").trim().toLowerCase() === normalizedBill
    );
    if (dupBill) {
      return NextResponse.json(
        {
          error: `Duplicate Party Bill Number "${cleanSupplierBillNo}" for "${d.partyName.trim()}" in FY (${inFyWindow.start} to ${inFyWindow.end}). Already entered on ${dupBill.voucher_number} (${dupBill.posting_date}).`,
        },
        { status: 409 }
      );
    }
  }

  const cleanPrefix = (d.voucherPrefix ?? "").replace(/[^A-Za-z0-9/_-]/g, "").toUpperCase();
  const manualNo = (d.voucherNumber ?? "").trim().replace(/[^A-Za-z0-9/_-]/g, "");
  const voucherNumber =
    manualNo ||
    `${cleanPrefix || `${entity.company_code}-${d.voucherType.slice(0, 3)}`}-${Date.now()
      .toString()
      .slice(-6)}`;
  const ewayNo =
    entity.is_gst_registered && d.generateEwayBill
      ? `EWB${Math.floor(100000000000 + Math.random() * 899999999999)}`
      : "";
  const irnNo =
    entity.is_gst_registered && d.voucherType === "SALES" && d.gstAmount > 0
      ? `IRN${crypto.randomUUID().replace(/-/g, "").slice(0, 24).toUpperCase()}`
      : "";

  const postingMs = new Date(d.postingDate).getTime();
  const resolvedSupplierDate =
    d.supplierInvoiceDate && /^\d{4}-\d{2}-\d{2}$/.test(d.supplierInvoiceDate)
      ? d.supplierInvoiceDate
      : d.voucherType === "PURCHASE" || d.voucherType === "EXPENSE"
        ? d.postingDate
        : "";
  const termsDays = d.paymentTermsDays ?? 0;
  const dueDate =
    termsDays <= 0 || Number.isNaN(postingMs)
      ? "N/A"
      : new Date(postingMs + termsDays * 86400000).toISOString().slice(0, 10);

  const result = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(vouchers)
      .values({
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        counterparty_entity_id: d.counterpartyEntityId ?? null,
        voucher_number: voucherNumber,
        voucher_type: d.voucherType,
        posting_date: d.postingDate,
        effective_date:
          d.effectiveDate && /^\d{4}-\d{2}-\d{2}$/.test(d.effectiveDate)
            ? d.effectiveDate
            : d.postingDate,
        supplier_invoice_no: (d.supplierInvoiceNo ?? "").trim(),
        supplier_invoice_date: resolvedSupplierDate,
        due_date: dueDate,
        payment_terms_days: termsDays,
        paid_amount: "0.00",
        payment_status: "OPEN",
        narration: d.narration,
        party_name: d.partyName,
        party_gstin: entity.is_gst_registered ? d.partyGstin.toUpperCase() : "",
        taxable_amount: d.taxableAmount.toFixed(2),
        gst_amount: entity.is_gst_registered ? d.gstAmount.toFixed(2) : "0.00",
        tds_amount: d.tdsAmount.toFixed(2),
        total_amount: totalDebit.toFixed(2),
        eway_bill_no: ewayNo,
        from_pincode: (d.fromPincode ?? "").replace(/\D/g, "").slice(0, 6),
        to_pincode: (d.toPincode ?? "").replace(/\D/g, "").slice(0, 6),
        distance_km: d.distanceKm ?? null,
        irn_no: irnNo,
        status: access.permissions.canPost ? "POSTED" : "DRAFT",
        created_by: user.email ?? user.id,
      })
      .returning({
        id: vouchers.id,
        voucher_number: vouchers.voucher_number,
        txid: sql<string>`pg_current_xact_id()::text`,
      });

    await tx.insert(journalLines).values(
      d.lines.map((line, index) => ({
        voucher_id: created.id,
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        account_id: line.accountId,
        cost_center_id: line.costCenterId ?? null,
        line_no: index + 1,
        debit: line.debit.toFixed(2),
        credit: line.credit.toFixed(2),
        hsn_code: line.hsnCode ?? "",
        gst_rate: (line.gstRate ?? 0).toFixed(2),
        is_rcm: Boolean(line.isRcm),
        item_description: line.itemDescription ?? "",
        description: line.description,
      }))
    );

    if (d.tdsAmount > 0) {
      await tx.insert(tdsChallans).values({
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        section_code: d.tdsSection ?? "194J",
        pan: (d.partyPan ?? "").toUpperCase(),
        deductee_name: d.partyName || "Vendor",
        gross_amount: d.taxableAmount.toFixed(2),
        tds_amount: d.tdsAmount.toFixed(2),
        status: "DEDUCTED",
      });
    }

    if (d.voucherType === "PAYROLL" && d.payrollEmployee) {
      const gross = d.payrollEmployee.grossSalary;
      const epfEmp = Number((Math.min(gross, 15000) * 0.12).toFixed(2));
      const epfEmpr = Number((Math.min(gross, 15000) * 0.12).toFixed(2));
      const esiEmp = gross <= 21000 ? Number((gross * 0.0075).toFixed(2)) : 0;
      const esiEmpr = gross <= 21000 ? Number((gross * 0.0325).toFixed(2)) : 0;
      const netPay = Number((gross - epfEmp - esiEmp - d.tdsAmount).toFixed(2));

      await tx.insert(payrollRuns).values({
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        month_label: d.payrollEmployee.monthLabel,
        employee_name: d.payrollEmployee.employeeName,
        uan_number: d.payrollEmployee.uanNumber,
        gross_salary: gross.toFixed(2),
        epf_employee: epfEmp.toFixed(2),
        epf_employer: epfEmpr.toFixed(2),
        esi_employee: esiEmp.toFixed(2),
        esi_employer: esiEmpr.toFixed(2),
        net_pay: netPay.toFixed(2),
        voucher_id: created.id,
      });
    }

    // Inter-branch automatic mirrored journal entry
    if (d.voucherType === "INTER_BRANCH" && d.counterpartyEntityId) {
      const counterpartyAccounts = await tx
        .select()
        .from(chartOfAccounts)
        .where(eq(chartOfAccounts.entity_id, d.counterpartyEntityId));
      const interBranchAcc = counterpartyAccounts.find((a) => a.gl_code === "190100");
      const cashOrBankAcc =
        counterpartyAccounts.find((a) => a.gl_code === "100200") ?? counterpartyAccounts[0];

      if (interBranchAcc && cashOrBankAcc) {
        const [mirrored] = await tx
          .insert(vouchers)
          .values({
            tenant_id: d.tenantId,
            entity_id: d.counterpartyEntityId,
            counterparty_entity_id: d.entityId,
            voucher_number: `${voucherNumber}-SYNC`,
            voucher_type: "INTER_BRANCH",
            posting_date: d.postingDate,
            narration: `Auto-synced from ${entity.company_code}: ${d.narration}`,
            party_name: entity.name,
            total_amount: totalDebit.toFixed(2),
            status: "POSTED",
            created_by: user.email ?? user.id,
          })
          .returning({ id: vouchers.id });

        await tx.insert(journalLines).values([
          {
            voucher_id: mirrored.id,
            tenant_id: d.tenantId,
            entity_id: d.counterpartyEntityId,
            account_id: cashOrBankAcc.id,
            line_no: 1,
            debit: totalDebit.toFixed(2),
            credit: "0.00",
            description: `Inter-branch receipt from ${entity.company_code}`,
          },
          {
            voucher_id: mirrored.id,
            tenant_id: d.tenantId,
            entity_id: d.counterpartyEntityId,
            account_id: interBranchAcc.id,
            line_no: 2,
            debit: "0.00",
            credit: totalDebit.toFixed(2),
            description: `Inter-branch control offset`,
          },
        ]);
      }
    }

    return created;
  });

  return NextResponse.json({ ok: true, voucher: result }, { status: 201 });
}

export async function PATCH(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    tenantId?: string;
    voucherId?: string;
    ewayBillNo?: string;
    fromPincode?: string;
    toPincode?: string;
    distanceKm?: number | null;
    irnNo?: string;
    postingDate?: string;
    effectiveDate?: string;
    supplierInvoiceNo?: string;
    supplierInvoiceDate?: string;
    narration?: string;
    partyName?: string;
    partyGstin?: string;
    taxableAmount?: number;
    gstAmount?: number;
    tdsAmount?: number;
    paymentTermsDays?: number;
    lines?: Array<{
      accountId: string;
      debit: number;
      credit: number;
      hsnCode?: string;
      gstRate?: number;
      isRcm?: boolean;
      itemDescription?: string;
      description?: string;
    }>;
  } | null;

  if (!body?.tenantId || !body?.voucherId) {
    return NextResponse.json({ error: "tenantId and voucherId required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 });
  }

  const updates: Partial<typeof vouchers.$inferInsert> = {};
  if (typeof body.ewayBillNo === "string" && body.ewayBillNo.trim()) {
    updates.eway_bill_no = body.ewayBillNo.trim();
  }
  if (typeof body.fromPincode === "string") {
    updates.from_pincode = body.fromPincode.replace(/\D/g, "").slice(0, 6);
  }
  if (typeof body.toPincode === "string") {
    updates.to_pincode = body.toPincode.replace(/\D/g, "").slice(0, 6);
  }
  if (typeof body.distanceKm === "number" && Number.isFinite(body.distanceKm)) {
    updates.distance_km = Math.max(0, Math.round(body.distanceKm));
  }
  if (typeof body.irnNo === "string" && body.irnNo.trim()) {
    updates.irn_no = body.irnNo.trim();
  }
  if (typeof body.postingDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.postingDate)) {
    updates.posting_date = body.postingDate;
  }
  if (typeof body.effectiveDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.effectiveDate)) {
    updates.effective_date = body.effectiveDate;
  }
  if (typeof body.supplierInvoiceNo === "string") {
    updates.supplier_invoice_no = body.supplierInvoiceNo.trim();
  }
  if (
    typeof body.supplierInvoiceDate === "string" &&
    (body.supplierInvoiceDate === "" || /^\d{4}-\d{2}-\d{2}$/.test(body.supplierInvoiceDate))
  ) {
    updates.supplier_invoice_date = body.supplierInvoiceDate;
  }

  // Prevent duplicate Supplier Bill Number per party within Financial Year on PATCH too
  if (updates.supplier_invoice_no && updates.supplier_invoice_no.trim()) {
    const [existingVoucher] = await db
      .select()
      .from(vouchers)
      .where(and(eq(vouchers.id, body.voucherId!), eq(vouchers.tenant_id, body.tenantId!)))
      .limit(1);
    if (existingVoucher && (existingVoucher.voucher_type === "PURCHASE" || existingVoucher.voucher_type === "EXPENSE")) {
      const checkParty = (updates.party_name ?? existingVoucher.party_name ?? "").trim().toLowerCase();
      const checkDate = updates.posting_date ?? existingVoucher.posting_date;
      const dt = new Date(`${checkDate}T00:00:00Z`);
      const yr = dt.getUTCMonth() >= 3 ? dt.getUTCFullYear() : dt.getUTCFullYear() - 1;
      const fyS = `${yr}-04-01`;
      const fyE = `${yr + 1}-03-31`;
      const peerRows = await db
        .select({
          id: vouchers.id,
          voucher_number: vouchers.voucher_number,
          party_name: vouchers.party_name,
          supplier_invoice_no: vouchers.supplier_invoice_no,
          posting_date: vouchers.posting_date,
        })
        .from(vouchers)
        .where(
          and(
            eq(vouchers.tenant_id, body.tenantId!),
            eq(vouchers.entity_id, existingVoucher.entity_id),
            ne(vouchers.id, existingVoucher.id),
            gte(vouchers.posting_date, fyS),
            lte(vouchers.posting_date, fyE)
          )
        );
      const dup = peerRows.find(
        (r) =>
          (r.party_name || "").trim().toLowerCase() === checkParty &&
          (r.supplier_invoice_no || "").trim().toLowerCase() === updates.supplier_invoice_no!.toLowerCase()
      );
      if (dup) {
        return NextResponse.json(
          {
            error: `Duplicate Party Bill Number "${updates.supplier_invoice_no}" for "${updates.party_name ?? existingVoucher.party_name}" in FY (${fyS} to ${fyE}).`,
          },
          { status: 409 }
        );
      }
    }
  }
  if (typeof body.narration === "string") updates.narration = body.narration;
  if (typeof body.partyName === "string") updates.party_name = body.partyName;
  if (typeof body.partyGstin === "string") updates.party_gstin = body.partyGstin.toUpperCase();
  if (typeof body.taxableAmount === "number") updates.taxable_amount = body.taxableAmount.toFixed(2);
  if (typeof body.gstAmount === "number") updates.gst_amount = body.gstAmount.toFixed(2);
  if (typeof body.tdsAmount === "number") updates.tds_amount = body.tdsAmount.toFixed(2);
  if (typeof body.paymentTermsDays === "number") updates.payment_terms_days = body.paymentTermsDays;

  if (Array.isArray(body.lines) && body.lines.length >= 2) {
    const dr = Number(body.lines.reduce((s, l) => s + Number(l.debit || 0), 0).toFixed(2));
    const cr = Number(body.lines.reduce((s, l) => s + Number(l.credit || 0), 0).toFixed(2));
    if (dr <= 0 || Math.abs(dr - cr) > 0.009) {
      return NextResponse.json({ error: `Double-entry imbalance: ${dr} vs ${cr}` }, { status: 400 });
    }
    updates.total_amount = dr.toFixed(2);
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: "No fields to update" }, { status: 400 });
  }

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(vouchers)
      .set(updates)
      .where(and(eq(vouchers.id, body.voucherId!), eq(vouchers.tenant_id, body.tenantId!)))
      .returning();
    if (!row) return null;

    if (Array.isArray(body.lines) && body.lines.length >= 2) {
      await tx.delete(journalLines).where(eq(journalLines.voucher_id, row.id));
      await tx.insert(journalLines).values(
        body.lines.map((l, idx) => ({
          voucher_id: row.id,
          tenant_id: body.tenantId!,
          entity_id: row.entity_id,
          account_id: l.accountId,
          line_no: idx + 1,
          debit: Number(l.debit || 0).toFixed(2),
          credit: Number(l.credit || 0).toFixed(2),
          hsn_code: l.hsnCode ?? "",
          gst_rate: Number(l.gstRate || 0).toFixed(2),
          is_rcm: Boolean(l.isRcm),
          item_description: l.itemDescription ?? "",
          description: l.description ?? "",
        }))
      );
    }
    return row;
  });

  if (!updated) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
  return NextResponse.json({ ok: true, voucher: updated });
}

export async function DELETE(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const voucherId = url.searchParams.get("voucherId");
  if (!tenantId || !voucherId) {
    return NextResponse.json({ error: "tenantId and voucherId required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access || !access.permissions.canDelete) {
    return NextResponse.json({ error: "RBAC: delete permission denied" }, { status: 403 });
  }

  await db
    .delete(vouchers)
    .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId)));

  return NextResponse.json({ ok: true });
}
