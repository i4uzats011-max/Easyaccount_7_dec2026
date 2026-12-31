import { NextResponse, connection } from "next/server";
import { buildBankTxDedupeFingerprint } from "@/lib/ml-anti-overfit";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  bankAllocations,
  bankSuspenseEntries,
  chartOfAccounts,
  cloudStorageConnections,
  db,
  entities,
  journalLines,
  partyProfiles,
  voucherAttachments,
  vouchers,
} from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { decryptSecretOrLegacy } from "@/lib/crypto";
import { parseEntityFeatures } from "@/lib/features";
import {
  loadBankMlStateForEntity,
  trainBankModelFromConfirmedEntries,
} from "@/lib/bank-ml-model";
import {
  saveFileToVpsStorage,
  uploadFileToCustomerCloud,
  type AttachmentStorageProvider,
  type ByosProvider,
} from "@/lib/byos";
import {
  matchBankStatementToEntity,
  predictBankEntriesForEntity,
  type BankEntryType,
  type BankRawTxnInput,
} from "@/lib/bank-ledger-predictor";
import {
  detectPaymentMode,
  extractBankRefAndParty,
  parseAnyBankStatementFile,
  type BankPaymentMode,
  type ParsedBankTxn,
} from "@/lib/bank-statement-parser";
import { requireSessionUser } from "@/lib/auth/server";

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const predictRequestSchema = z.object({
  action: z.literal("predict"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  bankAccountId: z.string().uuid().optional().nullable(),
  transactions: z
    .array(
      z.object({
        id: z.string().optional(),
        suspenseId: z.string().uuid().optional(),
        date: z.string().min(4).max(20),
        partyName: z.string().max(180).optional().default(""),
        amount: z.number().nonnegative(),
        type: z.enum(["PAYMENT", "RECEIPT"]),
        narration: z.string().max(600).optional().default(""),
        refNo: z.string().max(80).optional().default(""),
        paymentMode: z.string().max(32).optional(),
      })
    )
    .max(2000),
});

const stageSuspenseSchema = z.object({
  action: z.literal("stage_suspense"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  sourceFormat: z.string().max(32).optional().default("CSV_EXCEL"),
  entries: z
    .array(
      z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        partyName: z.string().max(180).optional().default(""),
        amount: z.number().positive(),
        type: z.enum(["PAYMENT", "RECEIPT"]),
        narration: z.string().max(500).optional().default(""),
        refNo: z.string().max(80).optional().default(""),
      })
    )
    .min(1)
    .max(2000),
});

const bulkPostEntrySchema = z.object({
  suspenseId: z.string().uuid().optional().nullable(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Valid YYYY-MM-DD date required"),
  partyName: z.string().trim().min(1, "Party / Ledger name required").max(180),
  amount: z.number().positive("Amount must be greater than zero"),
  type: z.enum(["PAYMENT", "RECEIPT"]),
  narration: z.string().max(600).optional().default(""),
  refNo: z.string().max(80).optional().default(""),
  paymentMode: z.string().max(40).optional().default("Bank Transfer"),
  targetAccountId: z.string().uuid().optional().nullable(),
  createNewLedger: z.boolean().optional().default(false),
  newLedgerGroup: z.enum(["ASSET", "LIABILITY", "REVENUE", "EXPENSE"]).optional(),
  newLedgerSubGroup: z.string().max(80).optional(),
  confirmed: z.boolean(),
});

const bulkPostSchema = z.object({
  action: z.literal("bulk_post"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  bankAccountId: z.string().uuid(),
  sourceFormat: z.string().max(32).optional().default("CSV_EXCEL"),
  companyConfirmed: z.literal(true),
  allowDuplicates: z.boolean().optional().default(false),
  entries: z.array(bulkPostEntrySchema).min(1, "At least one bank entry is required").max(1000),
});

function dateRangeFromTxns(list: Array<{ date?: string }>): { minDate?: string; maxDate?: string } | undefined {
  const ds = list
    .map((x) => String(x.date || "").trim())
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  return ds.length > 0 ? { minDate: ds[0], maxDate: ds[ds.length - 1] } : undefined;
}

async function loadEntityPredictionContext(
  tenantId: string,
  entityId: string,
  dateRange?: { minDate?: string; maxDate?: string }
) {
  const shiftIsoDate = (iso: string, days: number): string => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return iso;
    return new Date(ms + days * 86400_000).toISOString().slice(0, 10);
  };
  const rangeMin = dateRange?.minDate && /^\d{4}-\d{2}-\d{2}$/.test(dateRange.minDate) ? shiftIsoDate(dateRange.minDate, -3) : "";
  const rangeMax = dateRange?.maxDate && /^\d{4}-\d{2}-\d{2}$/.test(dateRange.maxDate) ? shiftIsoDate(dateRange.maxDate, 3) : "";

  const [entAccounts, entParties, recentVouchers, rangeVouchers, mlLoaded] = await Promise.all([
    db
      .select()
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, entityId))),
    db
      .select()
      .from(partyProfiles)
      .where(and(eq(partyProfiles.tenant_id, tenantId), eq(partyProfiles.entity_id, entityId))),
    db
      .select()
      .from(vouchers)
      .where(and(eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .orderBy(desc(vouchers.posting_date), desc(vouchers.created_at))
      .limit(600),
    rangeMin && rangeMax
      ? db
          .select()
          .from(vouchers)
          .where(
            and(
              eq(vouchers.tenant_id, tenantId),
              eq(vouchers.entity_id, entityId),
              sql`${vouchers.posting_date} >= ${rangeMin}`,
              sql`${vouchers.posting_date} <= ${rangeMax}`,
              inArray(vouchers.voucher_type, ["PAYMENT", "RECEIPT", "CONTRA", "BANK", "JOURNAL"])
            )
          )
      : Promise.resolve([]),
    loadBankMlStateForEntity(tenantId, entityId).catch(() => ({
      state: null,
      stats: null,
    })),
  ]);

  const vchMap = new Map<string, (typeof recentVouchers)[number]>();
  for (const v of rangeVouchers) vchMap.set(v.id, v);
  for (const v of recentVouchers) vchMap.set(v.id, v);
  const entVouchers = Array.from(vchMap.values());

  const voucherIds = recentVouchers.map((v) => v.id);
  const entLines =
    voucherIds.length > 0
      ? await db
          .select({
            id: journalLines.id,
            voucher_id: journalLines.voucher_id,
            account_id: journalLines.account_id,
            debit: journalLines.debit,
            credit: journalLines.credit,
            description: journalLines.description,
          })
          .from(journalLines)
          .where(inArray(journalLines.voucher_id, voucherIds))
      : [];

  return {
    entAccounts,
    entParties,
    entVouchers,
    entLines,
    learnedModelState: mlLoaded.state,
    bankModelStats: mlLoaded.stats,
  };
}

function expandParsedTxnsToRawInputs(parsedTxns: ParsedBankTxn[]): BankRawTxnInput[] {
  const out: BankRawTxnInput[] = [];
  for (let i = 0; i < parsedTxns.length; i++) {
    const t = parsedTxns[i];
    const cleanNarr = t.description.replace(/\[(?:Ref|Party|Bank):[^\]]+\]/gi, "").replace(/\s+/g, " ").trim();
    if (t.debit > 0) {
      out.push({
        id: `p-${i}-dr`,
        date: t.txnDate,
        partyName: t.suggestedParty || "",
        amount: Number(t.debit.toFixed(2)),
        type: "PAYMENT",
        narration: cleanNarr,
        refNo: t.refNo || "",
        paymentMode: t.paymentMode || detectPaymentMode(cleanNarr),
      });
    }
    if (t.credit > 0) {
      out.push({
        id: `p-${i}-cr`,
        date: t.txnDate,
        partyName: t.suggestedParty || "",
        amount: Number(t.credit.toFixed(2)),
        type: "RECEIPT",
        narration: cleanNarr,
        refNo: t.refNo || "",
        paymentMode: t.paymentMode || detectPaymentMode(cleanNarr),
      });
    }
  }
  return out;
}

function normLedgerKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

export async function GET(request: Request) {
  await connection();
  const url = new URL(request.url);
  if (url.searchParams.get("template") === "true") {
    const csv = [
      "date,party_name,amount,type,narration,ref_no",
      "2026-12-06,Godrej Interio,15000.00,PAYMENT,NEFT Vendor Office Furniture,HDFCN000123456",
      "2026-12-06,Acme Corp,59000.00,RECEIPT,IMPS Customer Invoice Receipt,634012345678",
      "2026-12-07,HDFC Bank Charges,354.00,PAYMENT,NEFT SMS & Account Maintenance Charges,CHG20261207",
    ].join("\n");
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="bank-statement-import-template.csv"',
      },
    });
  }

  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const tenantId = url.searchParams.get("tenantId");
  const entityId = url.searchParams.get("entityId");
  const withPredictions = url.searchParams.get("withPredictions") === "true";
  if (!tenantId || !UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await ensureErpSchemaReady();

  const branchEntityId = access.permissions.entityId;
  if (branchEntityId && entityId && entityId !== "ALL" && entityId !== branchEntityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  const effectiveEntityId = branchEntityId || (entityId && entityId !== "ALL" ? entityId : "");
  const whereCond = effectiveEntityId
    ? and(eq(bankSuspenseEntries.tenant_id, tenantId), eq(bankSuspenseEntries.entity_id, effectiveEntityId))
    : eq(bankSuspenseEntries.tenant_id, tenantId);

  const rows = await db
    .select()
    .from(bankSuspenseEntries)
    .where(whereCond)
    .orderBy(desc(bankSuspenseEntries.created_at))
    .limit(250);

  if (!withPredictions) {
    return NextResponse.json({ entries: rows });
  }

  const pending = rows.filter((r) => r.status === "SUSPENSE");
  const targetEntId = effectiveEntityId || pending[0]?.entity_id;
  if (!targetEntId || pending.length === 0) {
    return NextResponse.json({ entries: rows, predictedRows: [] });
  }

  const scopedPending = pending.filter((r) => r.entity_id === targetEntId);
  const rawInputs: BankRawTxnInput[] = scopedPending.map((r) => {
    const dr = Number(r.debit || 0);
    const cr = Number(r.credit || 0);
    const isReceipt = cr > dr;
    const partyMatch = r.description.match(/\[Party:\s*([^\]]+)\]/i);
    const refMatch = r.description.match(/\[Ref:\s*([^\]]+)\]/i);
    const cleanNarr = r.description.replace(/\[(?:Ref|Party|Bank):[^\]]+\]/gi, "").replace(/\s+/g, " ").trim();
    const extracted = extractBankRefAndParty(cleanNarr, refMatch?.[1] ?? "");
    return {
      id: r.id,
      suspenseId: r.id,
      date: r.txn_date,
      partyName: partyMatch?.[1]?.trim() || extracted.suggestedParty || "",
      amount: Number(Math.max(dr, cr).toFixed(2)),
      type: (isReceipt ? "RECEIPT" : "PAYMENT") as BankEntryType,
      narration: cleanNarr,
      refNo: refMatch?.[1]?.trim() || extracted.refNo,
      paymentMode: extracted.paymentMode,
    };
  });

  const ctx = await loadEntityPredictionContext(tenantId, targetEntId, dateRangeFromTxns(rawInputs));
  const predictedRows = predictBankEntriesForEntity({
    transactions: rawInputs,
    accounts: ctx.entAccounts,
    partyProfiles: ctx.entParties,
    historicalVouchers: ctx.entVouchers,
    historicalJournalLines: ctx.entLines,
    learnedModelState: ctx.learnedModelState,
  });

  return NextResponse.json({
    entries: rows,
    entityId: targetEntId,
    predictedRows,
    bankModelStats: ctx.bankModelStats,
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await ensureErpSchemaReady();

  const contentType = request.headers.get("content-type") ?? "";

  // 1) Multipart file upload (Excel / PDF / CSV / Image / MT940 / XML / JSON / any file)
  if (contentType.includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return NextResponse.json({ error: "Invalid multipart form-data upload." }, { status: 400 });
    }
    const tenantId = String(form.get("tenantId") ?? "").trim();
    const entityId = String(form.get("entityId") ?? "").trim();
    const bankHint = String(form.get("bankHint") ?? "").trim();
    const pdfPassword = String(form.get("password") ?? "").trim();
    const mode = String(form.get("mode") ?? "legacy").trim().toLowerCase();
    const file = form.get("file");

    if (!tenantId || !UUID_RE.test(tenantId) || !(file instanceof File)) {
      return NextResponse.json({ error: "Valid tenantId UUID and file required" }, { status: 400 });
    }
    if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
      return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
    }
    if (file.size === 0) {
      return NextResponse.json({ error: "Uploaded file is empty" }, { status: 400 });
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ error: "File exceeds 25 MB limit" }, { status: 400 });
    }

    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (access.permissions.entityId && entityId && entityId !== "ALL" && entityId !== access.permissions.entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }
    if (access.permissions.entityId && mode === "attach_source" && entityId !== access.permissions.entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }
    if (mode !== "preview" && !access.permissions.canCreate) {
      return NextResponse.json({ error: "RBAC: create permission required for bank upload/staging." }, { status: 403 });
    }

    // Special mode: save source bank statement PDF/Excel/Image ONCE and map it to every posted voucherId
    if (mode === "attach_source") {
      const voucherIdsRaw = String(form.get("voucherIds") ?? "[]");
      const provider = String(form.get("provider") ?? "VPS_SERVER").toUpperCase() as AttachmentStorageProvider;
      if (!entityId || !UUID_RE.test(entityId)) return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });

      let voucherIds: string[] = [];
      try {
        const parsedIds = JSON.parse(voucherIdsRaw);
        if (Array.isArray(parsedIds)) {
          voucherIds = parsedIds.filter((x): x is string => typeof x === "string" && UUID_RE.test(x));
        }
      } catch {
        voucherIds = [];
      }
      if (voucherIds.length === 0) {
        return NextResponse.json({ error: "voucherIds[] required to map source file" }, { status: 400 });
      }

      // Verify all voucherIds belong strictly to (tenantId, entityId)
      const validVoucherRows = await db
        .select({ id: vouchers.id })
        .from(vouchers)
        .where(
          and(
            eq(vouchers.tenant_id, tenantId),
            eq(vouchers.entity_id, entityId),
            inArray(vouchers.id, voucherIds)
          )
        );
      if (validVoucherRows.length === 0) {
        return NextResponse.json({ error: "No matching vouchers found for this company" }, { status: 404 });
      }
      const verifiedIds = validVoucherRows.map((v) => v.id);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mimeType = file.type || "application/octet-stream";

      if (provider === "VPS_SERVER" || provider === "SHARE_URL") {
        // Save physical file ONCE inside a batch folder, then map a voucher_attachments record to every voucher
        const stored = await saveFileToVpsStorage({
          tenantId,
          entityId,
          voucherId: `bank_batch_${Date.now().toString(36)}`,
          fileName: file.name,
          bytes,
        });

        const insertedRows = await db
          .insert(voucherAttachments)
          .values(
            verifiedIds.map((vid) => ({
              tenant_id: tenantId,
              entity_id: entityId,
              voucher_id: vid,
              provider: "VPS_SERVER",
              file_id: stored.fileId,
              file_name: file.name,
              mime_type: mimeType,
              file_size: file.size,
              folder_path: stored.relativePath,
              web_view_link: "/api/byos/file/pending",
              verified: true,
            }))
          )
          .returning();

        // Update each row's web_view_link to its own authenticated /api/byos/file/<id> endpoint
        let sampleViewUrl = "";
        await db.transaction(async (tx) => {
          for (let i = 0; i < insertedRows.length; i++) {
            const url = `/api/byos/file/${insertedRows[i].id}`;
            if (i === 0) sampleViewUrl = url;
            await tx
              .update(voucherAttachments)
              .set({ web_view_link: url })
              .where(eq(voucherAttachments.id, insertedRows[i].id));
          }
        });

        return NextResponse.json(
          {
            ok: true,
            provider: "VPS_SERVER",
            fileName: file.name,
            mappedCount: insertedRows.length,
            sampleViewUrl,
          },
          { status: 201 }
        );
      }

      const cloudProvider: ByosProvider =
        provider === "ONEDRIVE" || provider === "DROPBOX" ? provider : "GOOGLE_DRIVE";
      const [conn] = await db
        .select()
        .from(cloudStorageConnections)
        .where(
          and(
            eq(cloudStorageConnections.tenant_id, tenantId),
            eq(cloudStorageConnections.provider, cloudProvider)
          )
        )
        .limit(1);
      const cloudAccessToken = decryptSecretOrLegacy(conn?.access_token);
      if (!cloudAccessToken) {
        return NextResponse.json(
          {
            error: `${cloudProvider} OAuth is not linked yet. Switch storage destination to VPS Server to save & map directly.`,
          },
          { status: 400 }
        );
      }

      const [entInfo] = await db
        .select({ company_code: entities.company_code })
        .from(entities)
        .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
        .limit(1);
      const branchFolder = `${conn.root_folder_path}/${entInfo?.company_code ?? "BANK"}/Bank_Statements`;
      let uploaded: Awaited<ReturnType<typeof uploadFileToCustomerCloud>>;
      try {
        uploaded = await uploadFileToCustomerCloud({
          provider: cloudProvider,
          accessToken: cloudAccessToken,
          folderPath: branchFolder,
          fileName: file.name,
          mimeType,
          bytes,
        });
      } catch (err) {
        return NextResponse.json(
          { error: err instanceof Error ? `Cloud storage upload failed: ${err.message}` : "Cloud storage upload failed." },
          { status: 502 }
        );
      }

      const insertedCloud = await db
        .insert(voucherAttachments)
        .values(
          verifiedIds.map((vid) => ({
            tenant_id: tenantId,
            entity_id: entityId,
            voucher_id: vid,
            provider: cloudProvider,
            file_id: uploaded.fileId,
            file_name: file.name,
            mime_type: mimeType,
            file_size: file.size,
            folder_path: branchFolder,
            web_view_link: uploaded.webViewLink,
            verified: uploaded.verified,
          }))
        )
        .returning();

      return NextResponse.json(
        {
          ok: true,
          provider: cloudProvider,
          fileName: file.name,
          mappedCount: insertedCloud.length,
          sampleViewUrl: uploaded.webViewLink,
        },
        { status: 201 }
      );
    }

    const branchEntityId = access.permissions.entityId;
    const [tenantEntities, allTenantAccounts] = await Promise.all([
      db
        .select()
        .from(entities)
        .where(
          branchEntityId
            ? and(eq(entities.tenant_id, tenantId), eq(entities.id, branchEntityId))
            : eq(entities.tenant_id, tenantId)
        ),
      db
        .select()
        .from(chartOfAccounts)
        .where(
          branchEntityId
            ? and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, branchEntityId))
            : eq(chartOfAccounts.tenant_id, tenantId)
        ),
    ]);

    if (tenantEntities.length === 0) {
      return NextResponse.json({ error: "Create at least one company before importing bank statements" }, { status: 400 });
    }

    let parsedStatement: Awaited<ReturnType<typeof parseAnyBankStatementFile>>;
    try {
      const buffer = Buffer.from(await file.arrayBuffer());
      parsedStatement = await parseAnyBankStatementFile({
        fileName: file.name,
        buffer,
        bankHint,
        password: pdfPassword,
        knownEntities: tenantEntities.map((e) => ({
          id: e.id,
          name: e.name,
          gstin: e.gstin,
          pan: e.pan_number,
        })),
      });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? `Could not parse bank statement: ${err.message}` : "Could not parse uploaded bank statement file." },
        { status: 422 }
      );
    }

    const { matchedEntity, matchedBankAccountId } = matchBankStatementToEntity({
      entities: tenantEntities,
      accounts: allTenantAccounts,
      detectedCompanyName: parsedStatement.detectedCompanyName,
      detectedGstin: parsedStatement.detectedGstin,
      detectedPan: parsedStatement.detectedPan,
      detectedAccountNo: parsedStatement.detectedAccountNo,
      detectedIfsc: parsedStatement.detectedIfsc,
      detectedBankName: parsedStatement.bankName,
    });

    const fallbackEntId =
      matchedEntity?.entityId ||
      (entityId && tenantEntities.some((e) => e.id === entityId) ? entityId : tenantEntities[0].id);

    const rawInputs = expandParsedTxnsToRawInputs(parsedStatement.transactions);
    const ctx = await loadEntityPredictionContext(tenantId, fallbackEntId, dateRangeFromTxns(rawInputs));
    const predictedRows = predictBankEntriesForEntity({
      transactions: rawInputs,
      accounts: ctx.entAccounts,
      partyProfiles: ctx.entParties,
      historicalVouchers: ctx.entVouchers,
      historicalJournalLines: ctx.entLines,
      selectedBankAccountId: matchedBankAccountId,
      learnedModelState: ctx.learnedModelState,
    });

    const sharedMeta = {
      ok: true,
      fileName: file.name,
      format: parsedStatement.format,
      usedOcr: parsedStatement.usedOcr,
      extractionMethod: parsedStatement.extractionMethod ?? parsedStatement.format,
      pagesScanned: parsedStatement.pagesScanned ?? 1,
      reconciliation: parsedStatement.reconciliation ?? null,
      diagnostics: parsedStatement.diagnostics ?? null,
      warning: parsedStatement.warning ?? null,
      detectedBank: parsedStatement.bankName,
      detectedCompanyName: parsedStatement.detectedCompanyName,
      detectedGstin: parsedStatement.detectedGstin,
      detectedPan: parsedStatement.detectedPan,
      detectedAccountNo: parsedStatement.detectedAccountNo,
      detectedIfsc: parsedStatement.detectedIfsc,
      periodFrom: parsedStatement.periodFrom,
      periodTo: parsedStatement.periodTo,
      openingBalance: parsedStatement.openingBalance,
      closingBalance: parsedStatement.closingBalance,
      matchedEntity,
      matchedBankAccountId,
      resolvedEntityId: fallbackEntId,
      rawCount: predictedRows.length,
      bankModelStats: ctx.bankModelStats,
    };

    // Preview mode: return rich parsed + predicted rows without mutating DB before user confirms company & entries
    if (mode === "preview") {
      return NextResponse.json({
        ...sharedMeta,
        mode: "preview",
        transactions: predictedRows,
      });
    }

    // Legacy compatibility mode: stage directly into bank_suspense_entries (safe when 0 rows!)
    if (!entityId || !tenantEntities.some((e) => e.id === entityId)) {
      return NextResponse.json({ error: "Valid entityId required for direct suspense staging" }, { status: 400 });
    }

    if (parsedStatement.transactions.length === 0) {
      return NextResponse.json(
        {
          ...sharedMeta,
          importedCount: 0,
          entries: [],
          transactions: [],
        },
        { status: 200 }
      );
    }

    const inserted = await db
      .insert(bankSuspenseEntries)
      .values(
        parsedStatement.transactions.map((t) => {
          const parts = [
            t.description,
            t.refNo && !t.description.includes(t.refNo) ? `[Ref: ${t.refNo}]` : "",
            t.suggestedParty ? `[Party: ${t.suggestedParty}]` : "",
            t.detectedBank && t.detectedBank !== "Universal Indian Bank" ? `[Bank: ${t.detectedBank}]` : "",
          ].filter(Boolean);
          return {
            tenant_id: tenantId,
            entity_id: entityId,
            txn_date: t.txnDate,
            description: parts.join(" ").slice(0, 480),
            debit: t.debit.toFixed(2),
            credit: t.credit.toFixed(2),
            source_format: parsedStatement.format,
            status: "SUSPENSE",
          };
        })
      )
      .returning();

    return NextResponse.json(
      {
        ...sharedMeta,
        importedCount: inserted.length,
        entries: inserted,
        transactions: predictedRows,
      },
      { status: 201 }
    );
  }

  // 2) JSON Actions
  const rawBody = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!rawBody) return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });

  // 2a-bis) Train self-learning bank_statement_ml directly from company's existing posted bank/payment/receipt/journal vouchers
  if (rawBody.action === "train_from_history") {
    const tId = String(rawBody.tenantId ?? "");
    const eId = String(rawBody.entityId ?? "");
    if (!tId || !UUID_RE.test(tId) || !eId || !UUID_RE.test(eId)) {
      return NextResponse.json({ error: "Valid tenantId and entityId UUIDs required" }, { status: 400 });
    }
    const access = await ensureTenantAccess(tId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (!access.permissions.canCreate && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "Write permission required to retrain bank ML model." }, { status: 403 });
    }
    if (access.permissions.entityId && access.permissions.entityId !== eId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

    const ctx = await loadEntityPredictionContext(tId, eId);
    const accMap = new Map(ctx.entAccounts.map((a) => [a.id, a]));
    const linesByVch = new Map<string, typeof ctx.entLines>();
    for (const jl of ctx.entLines) {
      const list = linesByVch.get(jl.voucher_id);
      if (list) list.push(jl);
      else linesByVch.set(jl.voucher_id, [jl]);
    }

    const trainingSamples: Array<{
      partyName: string;
      narration: string;
      ledgerName: string;
      glCode: string;
      subGroup: string;
      txnType: "PAYMENT" | "RECEIPT";
    }> = [];

    for (const v of ctx.entVouchers) {
      if (v.status && v.status !== "POSTED") continue;
      if (!["PAYMENT", "RECEIPT", "BANK", "JOURNAL"].includes(v.voucher_type)) continue;
      const vLines = linesByVch.get(v.id) ?? [];
      const nonBankLine = vLines.find((jl) => {
        const acc = jl.account_id ? accMap.get(jl.account_id) : undefined;
        return acc && !acc.is_bank_account && !/bank accounts?/i.test(acc.sub_group || "") && acc.gl_code !== "100200";
      });
      const acc = nonBankLine?.account_id ? accMap.get(nonBankLine.account_id) : undefined;
      const ledgerName = acc?.name || v.party_name;
      if (!ledgerName) continue;
      const txnType: "PAYMENT" | "RECEIPT" =
        v.voucher_type === "RECEIPT"
          ? "RECEIPT"
          : v.voucher_type === "PAYMENT"
            ? "PAYMENT"
            : Number(nonBankLine?.credit || 0) > Number(nonBankLine?.debit || 0)
              ? "RECEIPT"
              : "PAYMENT";
      trainingSamples.push({
        partyName: v.party_name || ledgerName,
        narration: v.narration || "",
        ledgerName,
        glCode: acc?.gl_code || "",
        subGroup: acc?.sub_group || "",
        txnType,
      });
    }

    const trained = await trainBankModelFromConfirmedEntries({
      tenantId: tId,
      entityId: eId,
      entries: trainingSamples,
    });
    return NextResponse.json({
      ok: true,
      trainedCount: trained.learnedEntries,
      bankModelStats: trained.stats,
    });
  }

  // 2a) Re-predict ledger names after user confirms/switches company or edits rows
  if (rawBody.action === "predict") {
    const parsed = predictRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid predict payload", details: parsed.error.flatten() }, { status: 400 });
    }
    const { tenantId, entityId, bankAccountId, transactions } = parsed.data;
    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (access.permissions.entityId && access.permissions.entityId !== entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

    const [ent] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (!ent) return NextResponse.json({ error: "Company not found" }, { status: 404 });

    const ctx = await loadEntityPredictionContext(tenantId, entityId, dateRangeFromTxns(transactions));
    const predictedRows = predictBankEntriesForEntity({
      transactions: transactions.map((t) => ({
        ...t,
        paymentMode: (t.paymentMode as BankPaymentMode | undefined) || detectPaymentMode(t.narration),
      })),
      accounts: ctx.entAccounts,
      partyProfiles: ctx.entParties,
      historicalVouchers: ctx.entVouchers,
      historicalJournalLines: ctx.entLines,
      selectedBankAccountId: bankAccountId ?? null,
      learnedModelState: ctx.learnedModelState,
    });
    return NextResponse.json({
      ok: true,
      entityId,
      transactions: predictedRows,
      bankModelStats: ctx.bankModelStats,
    });
  }

  // 2b) Stage reviewed rows into bank_suspense_entries under confirmed entity
  if (rawBody.action === "stage_suspense") {
    const parsed = stageSuspenseSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid stage payload", details: parsed.error.flatten() }, { status: 400 });
    }
    const { tenantId, entityId, sourceFormat, entries: rows } = parsed.data;
    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access || !access.permissions.canCreate) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (access.permissions.entityId && access.permissions.entityId !== entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

    const [ent] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (!ent) return NextResponse.json({ error: "Company not found" }, { status: 404 });

    const existingSuspense = await db
      .select({
        txn_date: bankSuspenseEntries.txn_date,
        description: bankSuspenseEntries.description,
        debit: bankSuspenseEntries.debit,
        credit: bankSuspenseEntries.credit,
      })
      .from(bankSuspenseEntries)
      .where(and(eq(bankSuspenseEntries.tenant_id, tenantId), eq(bankSuspenseEntries.entity_id, entityId)))
      .limit(5000);
    const seenFingerprints = new Set(
      existingSuspense.map((s) =>
        buildBankTxDedupeFingerprint({
          date: s.txn_date,
          amount: Math.max(Number(s.debit || 0), Number(s.credit || 0)),
          type: Number(s.debit || 0) >= Number(s.credit || 0) ? "DR" : "CR",
          narration: s.description,
        })
      )
    );
    const uniqueRows: typeof rows = [];
    let skippedDuplicatesCount = 0;
    for (const r of rows) {
      const fp = buildBankTxDedupeFingerprint({
        date: r.date,
        amount: r.amount,
        type: r.type === "PAYMENT" ? "DR" : "CR",
        utrOrRef: r.refNo || undefined,
        narration: r.narration || r.partyName || undefined,
      });
      if (seenFingerprints.has(fp)) {
        skippedDuplicatesCount += 1;
        continue;
      }
      seenFingerprints.add(fp);
      uniqueRows.push(r);
    }

    const inserted =
      uniqueRows.length > 0
        ? await db
            .insert(bankSuspenseEntries)
            .values(
              uniqueRows.map((r) => {
                const parts = [
                  r.narration || `${r.type === "RECEIPT" ? "Receipt" : "Payment"} ${r.partyName}`,
                  r.refNo ? `[Ref: ${r.refNo}]` : "",
                  r.partyName ? `[Party: ${r.partyName}]` : "",
                ].filter(Boolean);
                return {
                  tenant_id: tenantId,
                  entity_id: entityId,
                  txn_date: r.date,
                  description: parts.join(" ").slice(0, 480),
                  debit: r.type === "PAYMENT" ? r.amount.toFixed(2) : "0.00",
                  credit: r.type === "RECEIPT" ? r.amount.toFixed(2) : "0.00",
                  source_format: sourceFormat,
                  status: "SUSPENSE",
                };
              })
            )
            .returning()
        : [];

    return NextResponse.json(
      { ok: true, stagedCount: inserted.length, skippedDuplicatesCount, entries: inserted },
      { status: 201 }
    );
  }

  // 2c) Bulk post — STRICT 100% USER CONFIRMATION ENFORCED
  if (rawBody.action === "bulk_post") {
    const parsed = bulkPostSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Validation failed — confirm company and verify all rows (date, party, amount > 0, Payment/Receipt).", details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    const { tenantId, entityId, bankAccountId, sourceFormat, entries: rows } = parsed.data;

    // Server-side 100% user confirmation gate
    const unconfirmedIndexes = rows
      .map((r, i) => (r.confirmed ? -1 : i + 1))
      .filter((n) => n > 0);
    if (unconfirmedIndexes.length > 0) {
      return NextResponse.json(
        {
          error: `All entries must be 100% confirmed by the user before posting. Unconfirmed row(s): ${unconfirmedIndexes.slice(0, 15).join(", ")}.`,
        },
        { status: 400 }
      );
    }

    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (access.permissions.entityId && access.permissions.entityId !== entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }
    if (!access.permissions.canPost) {
      return NextResponse.json(
        { error: "RBAC: Posting bank vouchers requires posting authority (Owner/Admin/Manager)" },
        { status: 403 }
      );
    }

    const [entityRow] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (!entityRow) return NextResponse.json({ error: "Confirmed company not found" }, { status: 404 });

    const entFlags = parseEntityFeatures(entityRow.feature_flags, entityRow.is_gst_registered);
    if (entFlags.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(entFlags.booksLockedUntil)) {
      const lockedRow = rows.find((r) => r.date <= entFlags.booksLockedUntil!);
      if (lockedRow) {
        return NextResponse.json(
          {
            error: `SAP OB52 Period Lock: Books for ${entityRow.name} are frozen up to ${entFlags.booksLockedUntil}. Row dated ${lockedRow.date} cannot be posted. Unlock in Company Setup (OB52) or filter out frozen dates.`,
          },
          { status: 403 }
        );
      }
    }

    const [entAccounts, entParties] = await Promise.all([
      db
        .select()
        .from(chartOfAccounts)
        .where(and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, entityId))),
      db
        .select()
        .from(partyProfiles)
        .where(and(eq(partyProfiles.tenant_id, tenantId), eq(partyProfiles.entity_id, entityId))),
    ]);

    const bankAcc = entAccounts.find((a) => a.id === bankAccountId);
    if (!bankAcc) {
      return NextResponse.json({ error: "Selected Bank GL account does not belong to confirmed company" }, { status: 400 });
    }

    let result: {
      postedCount: number;
      createdLedgersCount: number;
      paymentCount: number;
      receiptCount: number;
      totalPaymentAmount: number;
      totalReceiptAmount: number;
      vouchers: Array<{
        id: string;
        voucherNumber: string;
        type: BankEntryType;
        date: string;
        partyName: string;
        ledgerName: string;
        glCode: string;
        subGroup: string;
        amount: number;
      }>;
    };
    // Server-side overlapping-period & duplicate bank entry guard (blocks re-importing already-entered transactions)
    if (!parsed.data.allowDuplicates) {
      const dr = dateRangeFromTxns(rows);
      if (dr?.minDate && dr?.maxDate) {
        const minPadded = new Date(Date.parse(dr.minDate) - 2 * 86400_000).toISOString().slice(0, 10);
        const maxPadded = new Date(Date.parse(dr.maxDate) + 2 * 86400_000).toISOString().slice(0, 10);
        const existingInPeriod = await db
          .select({
            id: vouchers.id,
            voucher_number: vouchers.voucher_number,
            voucher_type: vouchers.voucher_type,
            posting_date: vouchers.posting_date,
            party_name: vouchers.party_name,
            narration: vouchers.narration,
            total_amount: vouchers.total_amount,
          })
          .from(vouchers)
          .where(
            and(
              eq(vouchers.tenant_id, tenantId),
              eq(vouchers.entity_id, entityId),
              eq(vouchers.status, "POSTED"),
              inArray(vouchers.voucher_type, ["PAYMENT", "RECEIPT", "CONTRA", "BANK", "JOURNAL"]),
              sql`${vouchers.posting_date} >= ${minPadded}`,
              sql`${vouchers.posting_date} <= ${maxPadded}`
            )
          );
        const dupConflicts: Array<{ rowNo: number; date: string; partyName: string; amount: number; existingVoucherNo: string; existingDate: string }> = [];
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          const rMs = Date.parse(r.date);
          const refLow = (r.refNo || "").trim().toLowerCase();
          const pNorm = normLedgerKey(r.partyName);
          for (const v of existingInPeriod) {
            if (Math.abs(Number(v.total_amount || 0) - r.amount) > 0.05) continue;
            const dDiff = Math.abs(rMs - Date.parse(v.posting_date)) / 86400_000;
            if (!Number.isFinite(dDiff) || dDiff > 2) continue;
            const vNarr = `${v.narration || ""} ${v.party_name || ""}`.toLowerCase();
            const refHit = refLow.length >= 6 && vNarr.includes(refLow);
            const partyHit = pNorm.length >= 4 && normLedgerKey(v.party_name || "").includes(pNorm);
            if (refHit || (dDiff === 0 && partyHit)) {
              dupConflicts.push({
                rowNo: i + 1,
                date: r.date,
                partyName: r.partyName,
                amount: r.amount,
                existingVoucherNo: v.voucher_number,
                existingDate: v.posting_date,
              });
              break;
            }
          }
        }
        if (dupConflicts.length > 0) {
          return NextResponse.json(
            {
              error: `Overlapping Period / Already Entered: ${dupConflicts.length} transaction(s) is period mein pehle se entered hain (e.g. Row #${dupConflicts[0].rowNo} ${dupConflicts[0].partyName} ₹${dupConflicts[0].amount.toFixed(2)} = ${dupConflicts[0].existingVoucherNo} on ${dupConflicts[0].existingDate}). Red rows ko remove karein ya override confirm karein.`,
              duplicateRows: dupConflicts,
            },
            { status: 409 }
          );
        }
      }
    }

    try {
      result = await db.transaction(async (tx) => {
      const accountById = new Map(entAccounts.map((a) => [a.id, a]));
      const accountByNormName = new Map(entAccounts.map((a) => [normLedgerKey(a.name), a]));
      const partyByNormName = new Set(entParties.map((p) => normLedgerKey(p.name)));
      const createdVouchers: Array<{
        id: string;
        voucherNumber: string;
        type: BankEntryType;
        date: string;
        partyName: string;
        ledgerName: string;
        glCode: string;
        subGroup: string;
        amount: number;
      }> = [];

      let createdLedgersCount = 0;
      let paymentCount = 0;
      let receiptCount = 0;
      let totalPaymentAmount = 0;
      let totalReceiptAmount = 0;
      let glSeq = Math.floor(Date.now() % 10000);
      const batchStamp = Date.now().toString(36).toUpperCase().slice(-5);

      for (let idx = 0; idx < rows.length; idx++) {
        const r = rows[idx];
        let targetAcc =
          r.targetAccountId && accountById.has(r.targetAccountId)
            ? accountById.get(r.targetAccountId)
            : undefined;

        // If user selected a different target or typed a new party name directly
        if (!targetAcc || r.createNewLedger) {
          const existingByName = accountByNormName.get(normLedgerKey(r.partyName));
          if (existingByName && !r.createNewLedger) {
            targetAcc = existingByName;
          } else if (existingByName) {
            targetAcc = existingByName;
          } else {
            const isReceipt = r.type === "RECEIPT";
            const grp = r.newLedgerGroup ?? (isReceipt ? "ASSET" : "LIABILITY");
            const subGrp = r.newLedgerSubGroup?.trim() || (isReceipt ? "Sundry Debtors" : "Sundry Creditors");
            const prefix = grp === "ASSET" ? "11" : grp === "LIABILITY" ? "20" : grp === "REVENUE" ? "41" : "51";
            glSeq = (glSeq + 1) % 10000;
            const [newAcc] = await tx
              .insert(chartOfAccounts)
              .values({
                tenant_id: tenantId,
                entity_id: entityId,
                gl_code: `${prefix}${String(glSeq).padStart(4, "0")}`,
                name: r.partyName.trim(),
                tally_original_name: r.partyName.trim(),
                account_group: grp,
                sub_group: subGrp,
                opening_balance: "0.00",
                is_billwise_on: /debtor|creditor/i.test(subGrp),
                effective_from: entityRow.books_beginning_from || r.date,
              })
              .returning();

            accountById.set(newAcc.id, newAcc);
            accountByNormName.set(normLedgerKey(newAcc.name), newAcc);
            targetAcc = newAcc;
            createdLedgersCount++;

            // Create Party Profile as Unregistered unless GSTIN is verified
            if (/debtor|creditor/i.test(subGrp) && !partyByNormName.has(normLedgerKey(newAcc.name))) {
              await tx.insert(partyProfiles).values({
                tenant_id: tenantId,
                entity_id: entityId,
                party_type: isReceipt ? "CUSTOMER" : "VENDOR",
                name: newAcc.name,
                tally_original_name: newAcc.name,
                gst_registration_type: "Unregistered",
                country_of_residence: "India",
                maintain_bill_by_bill: true,
              });
              partyByNormName.add(normLedgerKey(newAcc.name));
            }
          }
        }

        if (!targetAcc) {
          throw new Error(`Row #${idx + 1} (${r.partyName}): Unable to resolve ledger account`);
        }

        const isReceipt = r.type === "RECEIPT";
        const amt = Number(r.amount.toFixed(2));
        const voucherNumber = `${isReceipt ? "RCT" : "PAY"}-BK-${batchStamp}-${String(idx + 1).padStart(3, "0")}`;
        const narrationClean = (r.narration || "").trim();
        const refClean = (r.refNo || "").trim();
        const fullNarr = [
          narrationClean || `${isReceipt ? "Bank Receipt from" : "Bank Payment to"} ${targetAcc.name}`,
          refClean && !narrationClean.includes(refClean) ? `[Ref: ${refClean}]` : "",
        ]
          .filter(Boolean)
          .join(" ")
          .slice(0, 750);

        const isPartyLedger = /debtor|creditor/i.test(targetAcc.sub_group || "");
        const payMode = r.paymentMode || detectPaymentMode(fullNarr);

        const [created] = await tx
          .insert(vouchers)
          .values({
            tenant_id: tenantId,
            entity_id: entityId,
            voucher_number: voucherNumber,
            voucher_type: isReceipt ? "RECEIPT" : "PAYMENT",
            voucher_sub_type: isReceipt ? "Bank Receipt (Statement)" : "Bank Payment (Statement)",
            posting_date: r.date,
            effective_date: r.date,
            narration: fullNarr,
            party_name: targetAcc.name,
            total_amount: amt.toFixed(2),
            status: "POSTED",
            payment_status: "PAID",
            paid_amount: amt.toFixed(2),
            created_by: user.email ?? user.id,
          })
          .returning({ id: vouchers.id, voucher_number: vouchers.voucher_number });

        await tx.insert(journalLines).values([
          {
            voucher_id: created.id,
            tenant_id: tenantId,
            entity_id: entityId,
            account_id: isReceipt ? bankAcc.id : targetAcc.id,
            line_no: 1,
            debit: amt.toFixed(2),
            credit: "0.00",
            is_party_ledger: !isReceipt && isPartyLedger,
            description: fullNarr,
          },
          {
            voucher_id: created.id,
            tenant_id: tenantId,
            entity_id: entityId,
            account_id: isReceipt ? targetAcc.id : bankAcc.id,
            line_no: 2,
            debit: "0.00",
            credit: amt.toFixed(2),
            is_party_ledger: isReceipt && isPartyLedger,
            description: fullNarr,
          },
        ]);

        await tx.insert(bankAllocations).values({
          voucher_id: created.id,
          tenant_id: tenantId,
          entity_id: entityId,
          bank_account_id: bankAcc.id,
          transaction_type: payMode,
          payment_favouring: targetAcc.name,
          instrument_date: r.date,
          bankers_date: r.date,
          utr_ref: refClean,
          brs_status: "Reconciled",
          amount: amt.toFixed(2),
          dr_cr: isReceipt ? "DR" : "CR",
        });

        if (r.suspenseId) {
          const [claimed] = await tx
            .update(bankSuspenseEntries)
            .set({
              target_account_id: targetAcc.id,
              reconciled_voucher_id: created.id,
              status: "RECONCILED",
            })
            .where(
              and(
                eq(bankSuspenseEntries.id, r.suspenseId),
                eq(bankSuspenseEntries.tenant_id, tenantId),
                eq(bankSuspenseEntries.entity_id, entityId),
                eq(bankSuspenseEntries.status, "SUSPENSE")
              )
            )
            .returning({ id: bankSuspenseEntries.id });
          if (!claimed) {
            throw new Error(`CONFLICT:Row #${idx + 1} (${r.partyName}) references a suspense entry that was already reconciled or removed.`);
          }
        } else {
          await tx.insert(bankSuspenseEntries).values({
            tenant_id: tenantId,
            entity_id: entityId,
            txn_date: r.date,
            description: `${fullNarr} [Party: ${targetAcc.name}]`.slice(0, 480),
            debit: isReceipt ? "0.00" : amt.toFixed(2),
            credit: isReceipt ? amt.toFixed(2) : "0.00",
            source_format: sourceFormat,
            target_account_id: targetAcc.id,
            reconciled_voucher_id: created.id,
            status: "RECONCILED",
          });
        }

        if (isReceipt) {
          receiptCount++;
          totalReceiptAmount += amt;
        } else {
          paymentCount++;
          totalPaymentAmount += amt;
        }

        createdVouchers.push({
          id: created.id,
          voucherNumber: created.voucher_number,
          type: r.type,
          date: r.date,
          partyName: r.partyName,
          ledgerName: targetAcc.name,
          glCode: targetAcc.gl_code || "",
          subGroup: targetAcc.sub_group || "",
          amount: amt,
        });
      }

      return {
        postedCount: createdVouchers.length,
        createdLedgersCount,
        paymentCount,
        receiptCount,
        totalPaymentAmount: Number(totalPaymentAmount.toFixed(2)),
        totalReceiptAmount: Number(totalReceiptAmount.toFixed(2)),
        vouchers: createdVouchers,
      };
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Bank bulk post failed.";
      if (msg.startsWith("CONFLICT:")) {
        return NextResponse.json({ error: msg.slice("CONFLICT:".length) }, { status: 409 });
      }
      throw err;
    }

    await appendTamperEvidentAuditLog({
      tenantId,
      actorUserId: user.id,
      actorEmail: user.email,
      action: "BANK_IMPORT_BATCH_POST",
      resourceType: "voucher_batch",
      resourceId: entityId,
      summary: `Posted ${result.postedCount} bank vouchers (${result.paymentCount} payments ₹${result.totalPaymentAmount}, ${result.receiptCount} receipts ₹${result.totalReceiptAmount}) from ${sourceFormat}`,
      after: {
        postedCount: result.postedCount,
        paymentCount: result.paymentCount,
        receiptCount: result.receiptCount,
        totalPaymentAmount: result.totalPaymentAmount,
        totalReceiptAmount: result.totalReceiptAmount,
        createdLedgersCount: result.createdLedgersCount,
      },
    });

    // Train persistent self-learning bank_statement_ml model from 100% user-confirmed entries
    const modelLearned = await trainBankModelFromConfirmedEntries({
      tenantId,
      entityId,
      entries: result.vouchers.map((v, i) => ({
        partyName: rows[i]?.partyName || v.partyName,
        narration: rows[i]?.narration || "",
        ledgerName: v.ledgerName,
        glCode: v.glCode,
        subGroup: v.subGroup,
        txnType: v.type,
      })),
    }).catch(() => null);

    return NextResponse.json({ ok: true, ...result, modelLearned }, { status: 201 });
  }

  // 3) Legacy single-row suspense reconcile (used by Auto-BRS in RegulationAndComplianceSuite.tsx)
  const body = rawBody as {
    tenantId?: string;
    suspenseId?: string;
    bankAccountId?: string;
    targetAccountId?: string;
    createPartyName?: string;
    createAccountGroup?: "ASSET" | "LIABILITY" | "REVENUE" | "EXPENSE";
  };
  if (!body?.tenantId || !UUID_RE.test(body.tenantId) || !body.suspenseId || !UUID_RE.test(body.suspenseId) || (!body.targetAccountId && !body.createPartyName?.trim())) {
    return NextResponse.json(
      { error: "Valid tenantId UUID, suspenseId UUID, and targetAccountId or createPartyName required" },
      { status: 400 }
    );
  }
  if (body.bankAccountId && !UUID_RE.test(body.bankAccountId)) {
    return NextResponse.json({ error: "Valid bankAccountId UUID required" }, { status: 400 });
  }
  if (body.targetAccountId && !UUID_RE.test(body.targetAccountId)) {
    return NextResponse.json({ error: "Valid targetAccountId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access || !access.permissions.canPost) {
    return NextResponse.json({ error: "RBAC: posting authority required to clear suspense entries" }, { status: 403 });
  }

  const [entry] = await db
    .select()
    .from(bankSuspenseEntries)
    .where(and(eq(bankSuspenseEntries.id, body.suspenseId), eq(bankSuspenseEntries.tenant_id, body.tenantId)))
    .limit(1);
  if (!entry) return NextResponse.json({ error: "Suspense entry not found" }, { status: 404 });
  if (entry.status !== "SUSPENSE") {
    return NextResponse.json({ error: "This bank suspense entry is already reconciled." }, { status: 409 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== entry.entity_id) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }

  const [suspEnt] = await db
    .select({ name: entities.name, feature_flags: entities.feature_flags, is_gst_registered: entities.is_gst_registered })
    .from(entities)
    .where(and(eq(entities.id, entry.entity_id), eq(entities.tenant_id, body.tenantId)))
    .limit(1);
  if (suspEnt) {
    const sf = parseEntityFeatures(suspEnt.feature_flags, suspEnt.is_gst_registered);
    if (sf.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(sf.booksLockedUntil) && entry.txn_date <= sf.booksLockedUntil) {
      return NextResponse.json(
        { error: `SAP OB52 Period Lock: Books for ${suspEnt.name} are frozen up to ${sf.booksLockedUntil}. Unlock in Company Setup (OB52) before clearing suspense entry dated ${entry.txn_date}.` },
        { status: 403 }
      );
    }
  }

  const accounts = await db
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.tenant_id, body.tenantId), eq(chartOfAccounts.entity_id, entry.entity_id)));
  const bankAcc =
    (body.bankAccountId ? accounts.find((a) => a.id === body.bankAccountId) : undefined) ??
    accounts.find((a) => a.gl_code === "100200") ??
    accounts.find((a) => /bank/i.test(a.name)) ??
    accounts[0];

  const initialTargetAcc = body.targetAccountId ? accounts.find((a) => a.id === body.targetAccountId) : undefined;
  const cleanCreateParty = (body.createPartyName || "").trim();
  const matchedExistingByName =
    !initialTargetAcc && cleanCreateParty
      ? accounts.find((a) => normLedgerKey(a.name) === normLedgerKey(cleanCreateParty))
      : undefined;
  const preResolvedTarget = initialTargetAcc ?? matchedExistingByName;

  if (!bankAcc || (!preResolvedTarget && !cleanCreateParty)) {
    return NextResponse.json({ error: "Target or Bank GL account not found" }, { status: 404 });
  }

  const amount = Math.max(Number(entry.debit), Number(entry.credit));
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: "Suspense entry amount must be a finite positive number." }, { status: 400 });
  }
  const isDeposit = Number(entry.credit) > Number(entry.debit);

  let alreadyCleared = false;
  let resolvedTargetAcc = preResolvedTarget ?? null;
  const voucher = await db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(bankSuspenseEntries)
      .set({
        status: "RECONCILED",
      })
      .where(
        and(
          eq(bankSuspenseEntries.id, entry.id),
          eq(bankSuspenseEntries.tenant_id, body.tenantId!),
          eq(bankSuspenseEntries.status, "SUSPENSE")
        )
      )
      .returning({ id: bankSuspenseEntries.id });
    if (!claimed) {
      alreadyCleared = true;
      return null;
    }

    let targetAcc = preResolvedTarget;
    if (!targetAcc && cleanCreateParty) {
      const group = body.createAccountGroup ?? (isDeposit ? "ASSET" : "LIABILITY");
      const [entRow] = await tx
        .select({ books_beginning_from: entities.books_beginning_from })
        .from(entities)
        .where(and(eq(entities.id, entry.entity_id), eq(entities.tenant_id, body.tenantId!)))
        .limit(1);
      const prefix = group === "ASSET" ? "11" : group === "LIABILITY" ? "20" : group === "REVENUE" ? "41" : "51";
      const [createdAcc] = await tx
        .insert(chartOfAccounts)
        .values({
          tenant_id: body.tenantId!,
          entity_id: entry.entity_id,
          gl_code: `${prefix}${Date.now().toString().slice(-4)}`,
          name: cleanCreateParty,
          tally_original_name: cleanCreateParty,
          account_group: group,
          sub_group: isDeposit ? "Sundry Debtors" : "Sundry Creditors",
          opening_balance: "0.00",
          effective_from:
            entRow?.books_beginning_from ||
            entry.txn_date ||
            (() => {
              const n = new Date(Date.now() + 330 * 60_000);
              const sy = n.getUTCMonth() >= 3 ? n.getUTCFullYear() : n.getUTCFullYear() - 1;
              return `${sy}-04-01`;
            })(),
        })
        .returning();
      targetAcc = createdAcc;
    }

    resolvedTargetAcc = targetAcc!;
    const isTargetParty = /debtor|creditor/i.test(targetAcc!.sub_group || "");

    const [created] = await tx
      .insert(vouchers)
      .values({
        tenant_id: body.tenantId!,
        entity_id: entry.entity_id,
        voucher_number: `${isDeposit ? "RCT" : "PAY"}-BRS-${Date.now().toString().slice(-6)}`,
        voucher_type: isDeposit ? "RECEIPT" : "PAYMENT",
        posting_date: entry.txn_date,
        narration: `BRS Reconciled: ${entry.description}`,
        party_name: targetAcc!.name,
        total_amount: amount.toFixed(2),
        status: "POSTED",
        payment_status: "PAID",
        paid_amount: amount.toFixed(2),
        created_by: user.email ?? user.id,
      })
      .returning({
        id: vouchers.id,
        voucher_number: vouchers.voucher_number,
        txid: sql<string>`pg_current_xact_id()::text`,
      });

    await tx.insert(journalLines).values([
      {
        voucher_id: created.id,
        tenant_id: body.tenantId!,
        entity_id: entry.entity_id,
        account_id: isDeposit ? bankAcc.id : targetAcc!.id,
        line_no: 1,
        debit: amount.toFixed(2),
        credit: "0.00",
        is_party_ledger: !isDeposit && isTargetParty,
        description: entry.description,
      },
      {
        voucher_id: created.id,
        tenant_id: body.tenantId!,
        entity_id: entry.entity_id,
        account_id: isDeposit ? targetAcc!.id : bankAcc.id,
        line_no: 2,
        debit: "0.00",
        credit: amount.toFixed(2),
        is_party_ledger: isDeposit && isTargetParty,
        description: entry.description,
      },
    ]);

    await tx.insert(bankAllocations).values({
      voucher_id: created.id,
      tenant_id: body.tenantId!,
      entity_id: entry.entity_id,
      bank_account_id: bankAcc.id,
      transaction_type: detectPaymentMode(entry.description),
      payment_favouring: targetAcc!.name,
      instrument_date: entry.txn_date,
      bankers_date: entry.txn_date,
      brs_status: "Reconciled",
      amount: amount.toFixed(2),
      dr_cr: isDeposit ? "DR" : "CR",
    });

    await tx
      .update(bankSuspenseEntries)
      .set({ target_account_id: targetAcc!.id, reconciled_voucher_id: created.id })
      .where(eq(bankSuspenseEntries.id, entry.id));

    return created;
  });

  if (alreadyCleared || !voucher || !resolvedTargetAcc) {
    return NextResponse.json({ error: "This bank suspense entry was already reconciled concurrently." }, { status: 409 });
  }
  const targetAcc = resolvedTargetAcc;

  // Also reinforce self-learning bank ML model on single-row reconciliation
  await trainBankModelFromConfirmedEntries({
    tenantId: body.tenantId,
    entityId: entry.entity_id,
    entries: [
      {
        partyName: targetAcc.name,
        narration: entry.description,
        ledgerName: targetAcc.name,
        glCode: targetAcc.gl_code,
        subGroup: targetAcc.sub_group || "",
        txnType: isDeposit ? "RECEIPT" : "PAYMENT",
      },
    ],
  }).catch(() => null);

  await appendTamperEvidentAuditLog({
    tenantId: body.tenantId,
    actorUserId: user.id,
    actorEmail: user.email,
    action: "BANK_SUSPENSE_CLEARED",
    resourceType: "voucher",
    resourceId: voucher.id,
    summary: `Cleared bank suspense ₹${amount.toFixed(2)} (${isDeposit ? "RECEIPT" : "PAYMENT"}) -> ${targetAcc.name}`,
  });

  return NextResponse.json({ ok: true, voucher });
}
