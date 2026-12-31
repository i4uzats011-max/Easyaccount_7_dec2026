import { NextResponse, connection } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { chartOfAccounts, db, entities, journalLines, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { reconcileStatementAgainstBooks, type ReconRowInput } from "@/lib/ledger-reconciliation";
import { matchLedgerEntriesWithConfidence } from "@/lib/ml-anti-overfit";
import { parseAnyBankStatementFile } from "@/lib/bank-statement-parser";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const jsonSchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid().optional().nullable(),
  mode: z.enum(["PARTY_LEDGER", "BANK"]).default("PARTY_LEDGER"),
  targetName: z.string().max(180).optional().default(""),
  accountId: z.string().uuid().optional().nullable(),
  maxDateDiffDays: z.number().int().min(0).max(60).optional().default(5),
  amountTolerance: z.number().min(0).max(5000).optional().default(2),
  externalRows: z.array(
    z.object({
      date: z.string(),
      narration: z.string().default(""),
      refNo: z.string().optional().default(""),
      debit: z.number().nonnegative().default(0),
      credit: z.number().nonnegative().default(0),
    })
  ).max(10000),
});

async function loadBookRows(params: {
  tenantId: string;
  entityId?: string | null;
  mode: "PARTY_LEDGER" | "BANK";
  targetName: string;
  accountId?: string | null;
}): Promise<ReconRowInput[]> {
  const entRows = await db.select().from(entities).where(eq(entities.tenant_id, params.tenantId));
  const entCodeMap = new Map(entRows.map((e) => [e.id, e.company_code]));

  if (params.accountId) {
    const conds = [
      eq(journalLines.tenant_id, params.tenantId),
      eq(journalLines.account_id, params.accountId),
      eq(vouchers.status, "POSTED"),
    ];
    if (params.entityId) conds.push(eq(journalLines.entity_id, params.entityId));
    const rows = await db
      .select({
        id: journalLines.id,
        entityId: journalLines.entity_id,
        date: vouchers.posting_date,
        narration: journalLines.description,
        voucherNarration: vouchers.narration,
        voucherNo: vouchers.voucher_number,
        voucherType: vouchers.voucher_type,
        debit: journalLines.debit,
        credit: journalLines.credit,
      })
      .from(journalLines)
      .innerJoin(vouchers, eq(journalLines.voucher_id, vouchers.id))
      .where(and(...conds))
      .limit(1500);
    return rows.map((r) => ({
      id: r.id,
      date: r.date,
      narration: r.narration || r.voucherNarration || "",
      voucherNo: r.voucherNo,
      voucherType: r.voucherType,
      entityCode: entCodeMap.get(r.entityId) || "",
      debit: Number(r.debit || 0),
      credit: Number(r.credit || 0),
    }));
  }

  const nameLower = params.targetName.trim().toLowerCase();
  if (!nameLower) return [];

  const escapedLike = nameLower.replace(/[\\%_]/g, "\\$&");
  const vConds = [
    eq(vouchers.tenant_id, params.tenantId),
    eq(vouchers.status, "POSTED"),
    sql`lower(trim(${vouchers.party_name})) LIKE ${`%${escapedLike}%`} ESCAPE '\\'`,
  ];
  if (params.entityId) vConds.push(eq(vouchers.entity_id, params.entityId));
  const vRows = await db.select().from(vouchers).where(and(...vConds)).limit(1500);

  return vRows.map((v) => {
    const amt = Number(v.total_amount || 0);
    const isDr = v.voucher_type === "SALES" || v.voucher_type === "DEBIT_NOTE" || v.voucher_type === "PAYMENT";
    return {
      id: v.id,
      date: v.posting_date,
      narration: v.narration || v.party_name || "",
      refNo: v.supplier_invoice_no || v.voucher_number,
      voucherNo: v.voucher_number,
      voucherType: v.voucher_type,
      entityCode: entCodeMap.get(v.entity_id) || "",
      debit: isDr ? amt : 0,
      credit: !isDr ? amt : 0,
    };
  });
}

export async function POST(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const contentType = request.headers.get("content-type") || "";
  if (contentType.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: "Invalid multipart form-data upload." }, { status: 400 });
    }
    const tenantId = String(form.get("tenantId") || "");
    const entityId = String(form.get("entityId") || "") || null;
    const mode = (String(form.get("mode") || "PARTY_LEDGER") === "BANK" ? "BANK" : "PARTY_LEDGER") as
      | "PARTY_LEDGER"
      | "BANK";
    const targetName = String(form.get("targetName") || "");
    const accountId = String(form.get("accountId") || "") || null;
    const file = form.get("file");
    if (!tenantId || !UUID_RE.test(tenantId) || !(file instanceof File)) {
      return NextResponse.json({ error: "Valid tenantId UUID and file are required" }, { status: 400 });
    }
    if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
      return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
    }
    if (accountId && !UUID_RE.test(accountId)) {
      return NextResponse.json({ error: "Valid accountId UUID required" }, { status: 400 });
    }
    if (file.size > 25 * 1024 * 1024) {
      return NextResponse.json({ error: "Statement file exceeds 25 MB limit." }, { status: 400 });
    }
    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (access.permissions.entityId && entityId && entityId !== "ALL" && access.permissions.entityId !== entityId) {
      return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
    }
    const branchForcedEntityId = access.permissions.entityId || (entityId && entityId !== "ALL" ? entityId : null);

    let parsedFile: Awaited<ReturnType<typeof parseAnyBankStatementFile>>;
    try {
      const buf = Buffer.from(await file.arrayBuffer());
      parsedFile = await parseAnyBankStatementFile({ fileName: file.name, buffer: buf });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? `Could not parse statement file: ${err.message}` : "Could not parse uploaded statement file." },
        { status: 422 }
      );
    }
    const externalRows: ReconRowInput[] = (parsedFile.transactions ?? []).map((r) => ({
      date: r.txnDate,
      narration: r.description || r.suggestedParty || "",
      refNo: r.refNo || "",
      debit: Number(r.debit || 0),
      credit: Number(r.credit || 0),
    }));

    // Auto-match GL account within scoped entity (avoids cross-subsidiary wrong GL mismatch)
    let resolvedAccountId = accountId;
    const scopedEntId = branchForcedEntityId;
    if (!resolvedAccountId && targetName.trim()) {
      const coaRows = await db
        .select({ id: chartOfAccounts.id, name: chartOfAccounts.name })
        .from(chartOfAccounts)
        .where(
          scopedEntId
            ? and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, scopedEntId))
            : eq(chartOfAccounts.tenant_id, tenantId)
        );
      const needle = targetName.trim().toLowerCase();
      const hit =
        coaRows.find((a) => a.name.trim().toLowerCase() === needle) ??
        coaRows.find((a) => a.name.toLowerCase().includes(needle));
      if (hit) resolvedAccountId = hit.id;
    }

    const bookRows = await loadBookRows({
      tenantId,
      entityId: scopedEntId,
      mode,
      targetName,
      accountId: resolvedAccountId,
    });
    const result = reconcileStatementAgainstBooks({ externalRows, bookRows, mode });
    const bookCandidates = bookRows.map((b, i) => ({
      id: String(b.id || `book_${i}`),
      date: b.date,
      amount: Math.max(Math.abs(Number(b.debit || 0)), Math.abs(Number(b.credit || 0))),
      refNo: b.refNo,
      partyName: b.narration,
    }));
    const mlConfidencePreview = externalRows.slice(0, 100).map((ext, i) => ({
      extIndex: i,
      refNo: ext.refNo || "",
      date: ext.date,
      amount: Math.max(Math.abs(Number(ext.debit || 0)), Math.abs(Number(ext.credit || 0))),
      ...matchLedgerEntriesWithConfidence(
        {
          id: `ext_${i}`,
          date: ext.date,
          amount: Math.max(Math.abs(Number(ext.debit || 0)), Math.abs(Number(ext.credit || 0))),
          refNo: ext.refNo,
          partyName: ext.narration,
        },
        bookCandidates
      ),
    }));
    return NextResponse.json({
      ok: true,
      fileName: file.name,
      parsedCount: externalRows.length,
      mlConfidencePreview,
      ...result,
    });
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = jsonSchema.safeParse(rawBody);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && d.entityId && d.entityId !== "ALL" && access.permissions.entityId !== d.entityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  const bookRows = await loadBookRows({
    tenantId: d.tenantId,
    entityId: access.permissions.entityId || (d.entityId && d.entityId !== "ALL" ? d.entityId : null),
    mode: d.mode,
    targetName: d.targetName,
    accountId: d.accountId ?? null,
  });
  const result = reconcileStatementAgainstBooks({
    externalRows: d.externalRows,
    bookRows,
    mode: d.mode,
    maxDateDiffDays: d.maxDateDiffDays,
    amountTolerance: d.amountTolerance,
  });
  const bookCandidatesJson = bookRows.map((b, i) => ({
    id: String(b.id || `book_${i}`),
    date: b.date,
    amount: Math.max(Math.abs(Number(b.debit || 0)), Math.abs(Number(b.credit || 0))),
    refNo: b.refNo,
    partyName: b.narration,
  }));
  const mlConfidencePreview = d.externalRows.slice(0, 100).map((ext, i) => ({
    extIndex: i,
    refNo: ext.refNo || "",
    date: ext.date,
    amount: Math.max(Math.abs(Number(ext.debit || 0)), Math.abs(Number(ext.credit || 0))),
    ...matchLedgerEntriesWithConfidence(
      {
        id: `ext_${i}`,
        date: ext.date,
        amount: Math.max(Math.abs(Number(ext.debit || 0)), Math.abs(Number(ext.credit || 0))),
        refNo: ext.refNo,
        partyName: ext.narration,
      },
      bookCandidatesJson
    ),
  }));
  return NextResponse.json({ ok: true, mlConfidencePreview, ...result });
}
