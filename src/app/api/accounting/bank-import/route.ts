import { NextResponse, connection } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { bankSuspenseEntries, chartOfAccounts, db, entities, journalLines, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { parseUniversalIndianBankStatement } from "@/lib/bank-statement-parser";

export async function GET(request: Request) {
  await connection();
  const url = new URL(request.url);
  if (url.searchParams.get("template") === "true") {
    const csv = [
      "txn_date,description,debit,credit,party_name,voucher_type,hsn_code,gst_rate",
      "2026-12-06,NEFT Vendor Office Furniture,15000,0,Godrej Interio,PURCHASE,9403,18",
      "2026-12-06,IMPS Receipt Customer Invoice,0,59000,Acme Corp,SALES,998314,18",
    ].join("\n");
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="sap-bank-import-template.csv"',
      },
    });
  }

  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId) return NextResponse.json({ error: "tenantId required" }, { status: 400 });

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const rows = await db
    .select()
    .from(bankSuspenseEntries)
    .where(eq(bankSuspenseEntries.tenant_id, tenantId))
    .orderBy(desc(bankSuspenseEntries.created_at))
    .limit(100);
  return NextResponse.json({ entries: rows });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const contentType = request.headers.get("content-type") ?? "";

  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    const tenantId = String(form.get("tenantId") ?? "");
    const entityId = String(form.get("entityId") ?? "");
    const bankHint = String(form.get("bankHint") ?? "").trim();
    const file = form.get("file");
    if (!tenantId || !entityId || !(file instanceof File)) {
      return NextResponse.json({ error: "tenantId, entityId, file required" }, { status: 400 });
    }

    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const buffer = Buffer.from(await file.arrayBuffer());
    const parsedStatement = parseUniversalIndianBankStatement({
      fileName: file.name,
      buffer,
      bankHint,
    });
    const format = parsedStatement.format;
    const parsedRows = parsedStatement.transactions.map((t) => {
      const parts = [
        t.description,
        t.refNo ? `[Ref: ${t.refNo}]` : "",
        t.suggestedParty ? `[Party: ${t.suggestedParty}]` : "",
        t.detectedBank && t.detectedBank !== "Generic Indian Bank" ? `[Bank: ${t.detectedBank}]` : "",
      ].filter(Boolean);
      return {
        txnDate: t.txnDate,
        description: parts.join(" ").slice(0, 480),
        debit: t.debit,
        credit: t.credit,
      };
    });

    const inserted = await db
      .insert(bankSuspenseEntries)
      .values(
        parsedRows.map((r) => ({
          tenant_id: tenantId,
          entity_id: entityId,
          txn_date: r.txnDate,
          description: r.description,
          debit: r.debit.toFixed(2),
          credit: r.credit.toFixed(2),
          source_format: format,
          status: "SUSPENSE",
        }))
      )
      .returning();

    return NextResponse.json(
      {
        ok: true,
        detectedBank: parsedStatement.bankName,
        format,
        importedCount: inserted.length,
        entries: inserted,
      },
      { status: 201 }
    );
  }

  // Reconcile suspense row -> create balanced double-entry voucher into user-selected GL account (or auto-create party GL)
  const body = (await request.json().catch(() => null)) as {
    tenantId?: string;
    suspenseId?: string;
    bankAccountId?: string;
    targetAccountId?: string;
    createPartyName?: string;
    createAccountGroup?: "ASSET" | "LIABILITY" | "REVENUE" | "EXPENSE";
  } | null;
  if (!body?.tenantId || !body.suspenseId || (!body.targetAccountId && !body.createPartyName?.trim())) {
    return NextResponse.json(
      { error: "tenantId, suspenseId, and targetAccountId or createPartyName required" },
      { status: 400 }
    );
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const [entry] = await db
    .select()
    .from(bankSuspenseEntries)
    .where(and(eq(bankSuspenseEntries.id, body.suspenseId), eq(bankSuspenseEntries.tenant_id, body.tenantId)))
    .limit(1);
  if (!entry) return NextResponse.json({ error: "Suspense entry not found" }, { status: 404 });

  const accounts = await db
    .select()
    .from(chartOfAccounts)
    .where(eq(chartOfAccounts.entity_id, entry.entity_id));
  const bankAcc =
    (body.bankAccountId ? accounts.find((a) => a.id === body.bankAccountId) : undefined) ??
    accounts.find((a) => a.gl_code === "100200") ??
    accounts.find((a) => /bank/i.test(a.name)) ??
    accounts[0];

  let targetAcc = body.targetAccountId ? accounts.find((a) => a.id === body.targetAccountId) : undefined;

  if (!targetAcc && body.createPartyName?.trim()) {
    const cleanParty = body.createPartyName.trim();
    const isDeposit = Number(entry.credit) > Number(entry.debit);
    const group = body.createAccountGroup ?? (isDeposit ? "ASSET" : "LIABILITY");
    const [entRow] = await db
      .select({ books_beginning_from: entities.books_beginning_from })
      .from(entities)
      .where(eq(entities.id, entry.entity_id))
      .limit(1);
    const prefix = group === "ASSET" ? "11" : group === "LIABILITY" ? "20" : group === "REVENUE" ? "41" : "51";
    const [createdAcc] = await db
      .insert(chartOfAccounts)
      .values({
        tenant_id: body.tenantId,
        entity_id: entry.entity_id,
        gl_code: `${prefix}${Date.now().toString().slice(-4)}`,
        name: cleanParty,
        account_group: group,
        sub_group: isDeposit ? "Sundry Debtors" : "Sundry Creditors",
        opening_balance: "0.00",
        effective_from: entRow?.books_beginning_from || entry.txn_date || "2026-04-01",
      })
      .returning();
    targetAcc = createdAcc;
  }

  if (!bankAcc || !targetAcc) {
    return NextResponse.json({ error: "Target or Bank GL account not found" }, { status: 404 });
  }

  const amount = Math.max(Number(entry.debit), Number(entry.credit));
  const isDeposit = Number(entry.credit) > Number(entry.debit);

  const voucher = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(vouchers)
      .values({
        tenant_id: body.tenantId!,
        entity_id: entry.entity_id,
        voucher_number: `BRS-${Date.now().toString().slice(-6)}`,
        voucher_type: "JOURNAL",
        posting_date: entry.txn_date,
        narration: `BRS Reconciled: ${entry.description}`,
        party_name: targetAcc.name,
        total_amount: amount.toFixed(2),
        status: "POSTED",
        payment_status: "PAID",
        paid_amount: amount.toFixed(2),
        created_by: user.email ?? user.id,
      })
      .returning({ id: vouchers.id, voucher_number: vouchers.voucher_number, txid: sql<string>`pg_current_xact_id()::text` });

    await tx.insert(journalLines).values([
      {
        voucher_id: created.id,
        tenant_id: body.tenantId!,
        entity_id: entry.entity_id,
        account_id: isDeposit ? bankAcc.id : targetAcc.id,
        line_no: 1,
        debit: amount.toFixed(2),
        credit: "0.00",
        description: entry.description,
      },
      {
        voucher_id: created.id,
        tenant_id: body.tenantId!,
        entity_id: entry.entity_id,
        account_id: isDeposit ? targetAcc.id : bankAcc.id,
        line_no: 2,
        debit: "0.00",
        credit: amount.toFixed(2),
        description: entry.description,
      },
    ]);

    await tx
      .update(bankSuspenseEntries)
      .set({
        target_account_id: targetAcc.id,
        reconciled_voucher_id: created.id,
        status: "RECONCILED",
      })
      .where(eq(bankSuspenseEntries.id, entry.id));

    return created;
  });

  return NextResponse.json({ ok: true, voucher });
}
