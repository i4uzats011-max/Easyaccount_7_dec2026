import { NextResponse, connection } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { bankSuspenseEntries, chartOfAccounts, db, journalLines, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";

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
    const file = form.get("file");
    if (!tenantId || !entityId || !(file instanceof File)) {
      return NextResponse.json({ error: "tenantId, entityId, file required" }, { status: 400 });
    }

    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const raw = new TextDecoder("latin1").decode(new Uint8Array(await file.arrayBuffer()));
    const isImage = file.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(file.name);
    const format = isImage ? "IMAGE" : file.name.toLowerCase().endsWith(".pdf") ? "PDF" : "CSV_EXCEL";

    const parsedRows: Array<{ txnDate: string; description: string; debit: number; credit: number }> = [];
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    for (const line of lines.slice(0, 50)) {
      const cols = line.split(/[,\t;]+/).map((c) => c.trim());
      if (cols.length >= 3 && !/date/i.test(cols[0])) {
        const debit = Number(cols[2]?.replace(/[^0-9.]/g, "")) || 0;
        const credit = Number(cols[3]?.replace(/[^0-9.]/g, "")) || 0;
        if (debit > 0 || credit > 0) {
          parsedRows.push({
            txnDate: cols[0].slice(0, 10) || new Date().toISOString().slice(0, 10),
            description: cols[1] || `Bank Entry (${file.name})`,
            debit,
            credit,
          });
        }
      }
    }

    if (parsedRows.length === 0) {
      const amtMatch = raw.match(/([0-9,]+(?:\.[0-9]{1,2})?)/);
      const amt = amtMatch ? Number(amtMatch[1].replace(/,/g, "")) || 1000 : 1000;
      parsedRows.push({
        txnDate: new Date().toISOString().slice(0, 10),
        description: `Imported ${format} statement: ${file.name}`,
        debit: amt,
        credit: 0,
      });
    }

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

    return NextResponse.json({ ok: true, importedCount: inserted.length, entries: inserted }, { status: 201 });
  }

  // Reconcile suspense row -> create balanced double-entry voucher into user-selected GL account
  const body = (await request.json().catch(() => null)) as {
    tenantId?: string;
    suspenseId?: string;
    targetAccountId?: string;
  } | null;
  if (!body?.tenantId || !body.suspenseId || !body.targetAccountId) {
    return NextResponse.json(
      { error: "tenantId, suspenseId, targetAccountId required" },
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
  const bankAcc = accounts.find((a) => a.gl_code === "100200") ?? accounts[0];
  const targetAcc = accounts.find((a) => a.id === body.targetAccountId);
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
