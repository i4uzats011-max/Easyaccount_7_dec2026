import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { chartOfAccounts, db, entities, journalLines, vouchers } from "@/db";
import { ensureFeatureLedgers, ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";

type ImportKind =
  | "GSTR1"
  | "GSTR2A"
  | "GSTR2B"
  | "GSTR3B"
  | "CREDIT_LEDGER"
  | "CASH_LEDGER"
  | "LIABILITY_LEDGER"
  | "PAYMENT_DETAILS";

const ALLOWED_IMPORT_TYPES = new Set<ImportKind>([
  "GSTR1",
  "GSTR2A",
  "GSTR2B",
  "GSTR3B",
  "CREDIT_LEDGER",
  "CASH_LEDGER",
  "LIABILITY_LEDGER",
  "PAYMENT_DETAILS",
]);

function isValidYmd(y: number, m: number, d: number): boolean {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function toIsoDate(raw: unknown, fallback: string): string {
  const s = String(raw ?? "").trim();
  if (/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(s)) {
    const [y, m, d] = s.split("-").map(Number);
    return isValidYmd(y, m, d) ? s : fallback;
  }
  const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const mon = Number(dmy[2]);
    const yr = Number(dmy[3]);
    if (isValidYmd(yr, mon, day)) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  }
  return fallback;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function num(val: unknown): number {
  const n = Number(val ?? 0);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    tenantId?: string;
    entityId?: string;
    importType?: ImportKind;
    postMissingToBooks?: boolean;
    payload?: unknown;
  } | null;

  if (!body?.tenantId || !UUID_RE.test(body.tenantId) || !body?.entityId || !UUID_RE.test(body.entityId) || !body?.importType || !ALLOWED_IMPORT_TYPES.has(body.importType) || !body?.payload) {
    return NextResponse.json(
      { error: "Valid tenantId UUID, entityId UUID, supported importType, and GST JSON payload are required" },
      { status: 400 }
    );
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== body.entityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  if (body.postMissingToBooks && !access.permissions.canPost && access.role !== "MASTER_ADMIN") {
    return NextResponse.json(
      { error: "Posting permission required to import missing GST portal entries directly into books." },
      { status: 403 }
    );
  }

  const [entity] = await db
    .select()
    .from(entities)
    .where(and(eq(entities.id, body.entityId), eq(entities.tenant_id, body.tenantId)))
    .limit(1);
  if (!entity) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

  const entFlags = parseEntityFeatures(entity.feature_flags, true);
  await ensureFeatureLedgers(body.tenantId, body.entityId, { ...entFlags, gst: true });

  const accRows = await db
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.tenant_id, body.tenantId), eq(chartOfAccounts.entity_id, body.entityId)));

  if (accRows.length === 0) {
    return NextResponse.json(
      { error: "Chart of Accounts is empty for this company/entity. Seed or import ledgers first." },
      { status: 400 }
    );
  }
  const accByCode = new Map(accRows.map((a) => [a.gl_code, a]));
  const salesAcc = accRows.find((a) => a.account_group === "REVENUE") ?? accRows[0];
  const purchAcc = accRows.find((a) => a.gl_code.startsWith("5001") || a.account_group === "EXPENSE") ?? accRows[0];
  const debtorAcc = accByCode.get("110100") ?? accRows.find((a) => a.account_group === "ASSET") ?? accRows[0];
  const creditorAcc = accByCode.get("200100") ?? accRows.find((a) => a.account_group === "LIABILITY") ?? accRows[0];
  const bankAcc = accByCode.get("100200") ?? debtorAcc;
  const creditLedgerAcc = accByCode.get("120100") ?? debtorAcc;
  const cashLedgerAcc = accByCode.get("120200") ?? debtorAcc;
  const liabilityLedgerAcc = accByCode.get("210100") ?? creditorAcc;

  const existingVouchers = (
    await db
      .select()
      .from(vouchers)
      .where(and(eq(vouchers.tenant_id, body.tenantId), eq(vouchers.entity_id, body.entityId)))
  ).filter((v) => v.status !== "CANCELLED" && v.status !== "REVERSED");

  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const lockedUntil =
    entFlags.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(entFlags.booksLockedUntil)
      ? entFlags.booksLockedUntil
      : "";
  let data: Record<string, unknown>;
  if (typeof body.payload === "string" && body.payload.length > 10 * 1024 * 1024) {
    return NextResponse.json({ error: "GST JSON payload exceeds 10 MB limit." }, { status: 413 });
  }
  try {
    data = (typeof body.payload === "string"
      ? JSON.parse(body.payload)
      : body.payload) as Record<string, unknown>;
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid payload");
  } catch {
    return NextResponse.json({ error: "Invalid GST JSON payload syntax." }, { status: 400 });
  }

  const report = {
    importType: body.importType,
    matchedCount: 0,
    mismatchCount: 0,
    missingInBooksCount: 0,
    importedVouchersCount: 0,
    importedJournalAmount: 0,
    rows: [] as Array<Record<string, unknown>>,
  };

  if (body.importType === "GSTR1" || body.importType === "GSTR2A" || body.importType === "GSTR2B") {
    const isSalesImport = body.importType === "GSTR1";
    const docData = (data.data as Record<string, unknown> | undefined)?.docdata as Record<string, unknown> | undefined;
    const rawB2b = data.b2b ?? docData?.b2b ?? [];
    const b2bList = Array.isArray(rawB2b) ? (rawB2b as Array<Record<string, unknown>>) : [];

    const flatInvoices: Array<{
      ctin: string;
      inum: string;
      idt: string;
      val: number;
      txval: number;
      gst: number;
      igst: number;
      cgst: number;
      sgst: number;
      cess: number;
    }> = [];

    for (const grp of b2bList) {
      if (flatInvoices.length >= 5000) break;
      if (!grp || typeof grp !== "object") continue;
      const ctin = String(grp.ctin ?? "").toUpperCase();
      const invs = Array.isArray(grp.inv) ? (grp.inv as Array<Record<string, unknown>>) : [];
      for (const inv of invs) {
        if (flatInvoices.length >= 5000) break;
        if (!inv || typeof inv !== "object") continue;
        const itms = Array.isArray(inv.itms) ? (inv.itms as Array<Record<string, unknown>>) : [];
        let tx = 0;
        let igst = 0;
        let cgst = 0;
        let sgst = 0;
        let cess = 0;
        for (const it of itms) {
          const det = (it.itm_det as Record<string, unknown> | undefined) ?? it;
          tx += Math.max(0, num(det.txval));
          igst += Math.max(0, num(det.iamt));
          cgst += Math.max(0, num(det.camt));
          sgst += Math.max(0, num(det.samt));
          cess += Math.max(0, num(det.csamt));
        }
        const gst = igst + cgst + sgst + cess;
        const total = num(inv.val) || Number((tx + gst).toFixed(2));
        if (tx === 0 && gst === 0 && total > 0) tx = total;
        flatInvoices.push({
          ctin,
          inum: String(inv.inum ?? inv.inv_no ?? ""),
          idt: toIsoDate(inv.idt, today),
          val: total,
          txval: Number(tx.toFixed(2)),
          gst: Number(gst.toFixed(2)),
          igst: Number(igst.toFixed(2)),
          cgst: Number(cgst.toFixed(2)),
          sgst: Number(sgst.toFixed(2)),
          cess: Number(cess.toFixed(2)),
        });
      }
    }

    const seenImportedKeys = new Set<string>();
    for (const item of flatInvoices) {
      const batchKey = `${(item.ctin || "").toUpperCase()}::${item.inum.trim().toLowerCase()}`;
      if (item.inum && seenImportedKeys.has(batchKey)) {
        report.rows.push({ ...item, status: "DUPLICATE_IN_JSON_SKIPPED" });
        continue;
      }
      if (item.inum) seenImportedKeys.add(batchKey);
      const match = existingVouchers.find((v) => {
        if (v.voucher_type !== (isSalesImport ? "SALES" : "PURCHASE")) return false;
        const noMatch =
          v.voucher_number.trim().toLowerCase() === item.inum.trim().toLowerCase() ||
          (v.supplier_invoice_no || "").trim().toLowerCase() === item.inum.trim().toLowerCase();
        const gstinMatch = !item.ctin || (v.party_gstin || "").toUpperCase() === item.ctin;
        return noMatch && gstinMatch;
      });

      if (match) {
        const bookTotal = num(match.total_amount);
        const diff = Number((bookTotal - item.val).toFixed(2));
        if (Math.abs(diff) <= 1) {
          report.matchedCount += 1;
          report.rows.push({ ...item, status: "MATCHED", bookVoucher: match.voucher_number, diff });
        } else {
          report.mismatchCount += 1;
          report.rows.push({ ...item, status: "AMOUNT_MISMATCH", bookVoucher: match.voucher_number, bookTotal, diff });
        }
      } else {
        report.missingInBooksCount += 1;
        let importedVoucherNo = "";
        let rowStatus = "MISSING_IN_BOOKS";
        if (body.postMissingToBooks && item.inum && item.val > 0) {
          if (lockedUntil && item.idt <= lockedUntil) {
            rowStatus = "PERIOD_LOCKED_SKIPPED";
          } else {
            // Guarantee strict double-entry Dr === Cr before posting
            const splitSum = num(item.txval + item.gst);
            const imbalance = num(item.val - splitSum);
            const balancedTxval = Math.abs(imbalance) > 0 ? num(item.val - item.gst) : item.txval;
            if (Math.abs(imbalance) > 1.0 || balancedTxval < 0 || item.gst < 0 || item.val <= 0) {
              rowStatus = "IMBALANCE_SKIPPED";
            } else {
              const created = await db.transaction(async (tx) => {
                const [vch] = await tx
                  .insert(vouchers)
                  .values({
                    tenant_id: body.tenantId!,
                    entity_id: body.entityId!,
                    voucher_type: isSalesImport ? "SALES" : "PURCHASE",
                    voucher_number: item.inum,
                    supplier_invoice_no: !isSalesImport ? item.inum : "",
                    supplier_invoice_date: !isSalesImport ? item.idt : "",
                    posting_date: item.idt,
                    effective_date: item.idt,
                    narration: `Imported from ${body.importType} GST Portal JSON (${item.ctin})`,
                    party_name: item.ctin || "GST Portal Party",
                    party_gstin: item.ctin,
                    taxable_amount: balancedTxval.toFixed(2),
                    gst_amount: item.gst.toFixed(2),
                    igst_amount: item.igst.toFixed(2),
                    cgst_amount: item.cgst.toFixed(2),
                    sgst_amount: item.sgst.toFixed(2),
                    cess_amount: item.cess.toFixed(2),
                    total_amount: item.val.toFixed(2),
                    status: "POSTED",
                    created_by: user.email ?? user.id,
                  })
                  .returning();
                if (!vch) return null;

                const taxAcc = isSalesImport ? liabilityLedgerAcc : creditLedgerAcc;
                const partyAcc = isSalesImport ? debtorAcc : creditorAcc;
                const headAcc = isSalesImport ? salesAcc : purchAcc;
                await tx.insert(journalLines).values([
                  {
                    tenant_id: body.tenantId!,
                    entity_id: body.entityId!,
                    voucher_id: vch.id,
                    account_id: partyAcc.id,
                    line_no: 1,
                    debit: isSalesImport ? item.val.toFixed(2) : "0",
                    credit: isSalesImport ? "0" : item.val.toFixed(2),
                    is_party_ledger: true,
                    description: `${body.importType} Party ${item.ctin}`,
                  },
                  {
                    tenant_id: body.tenantId!,
                    entity_id: body.entityId!,
                    voucher_id: vch.id,
                    account_id: headAcc.id,
                    line_no: 2,
                    debit: isSalesImport ? "0" : balancedTxval.toFixed(2),
                    credit: isSalesImport ? balancedTxval.toFixed(2) : "0",
                    description: `${body.importType} Taxable`,
                  },
                  ...(item.gst > 0
                    ? [
                        {
                          tenant_id: body.tenantId!,
                          entity_id: body.entityId!,
                          voucher_id: vch.id,
                          account_id: taxAcc.id,
                          line_no: 3,
                          debit: isSalesImport ? "0" : item.gst.toFixed(2),
                          credit: isSalesImport ? item.gst.toFixed(2) : "0",
                          gst_rate: balancedTxval > 0 ? ((item.gst / balancedTxval) * 100).toFixed(2) : "18",
                          description: `${body.importType} GST`,
                        },
                      ]
                    : []),
                ]);
                return vch;
              });

              if (created) {
                report.importedVouchersCount += 1;
                report.importedJournalAmount = num(report.importedJournalAmount + item.val);
                importedVoucherNo = created.voucher_number;
                rowStatus = "IMPORTED_TO_BOOKS";
              }
            }
          }
        }
        report.rows.push({
          ...item,
          status: rowStatus,
          bookVoucher: importedVoucherNo || undefined,
        });
      }
    }

    if (report.importedVouchersCount > 0) {
      await appendTamperEvidentAuditLog({
        tenantId: body.tenantId,
        actorUserId: user.id,
        actorEmail: user.email,
        action: "GST_JSON_IMPORT_POSTED",
        resourceType: "GST_IMPORT",
        resourceId: `${body.importType}:${body.entityId}`,
        summary: `Posted ${report.importedVouchersCount} ${body.importType} voucher(s) into books`,
      });
    }
    return NextResponse.json({ ok: true, report });
  }

  // Electronic Ledgers (Credit Ledger / Cash Ledger / Liability Ledger / Payment PMT-06 / GSTR-3B)
  const supDet = (data.sup_details as Record<string, Record<string, unknown>> | undefined)?.osup_det;
  const itcNet = (data.itc_elg as Record<string, Record<string, unknown>> | undefined)?.itc_net;

  const portalAmount =
    num(data.totalAmount ?? data.amount ?? data.tot_amt ?? data.cl_bal ?? data.balance) ||
    num(data.igst ?? data.iamt) + num(data.cgst ?? data.camt) + num(data.sgst ?? data.samt) + num(data.cess ?? data.csamt) ||
    (body.importType === "GSTR3B" && supDet
      ? num(supDet.iamt) + num(supDet.camt) + num(supDet.samt)
      : itcNet
        ? num(itcNet.iamt) + num(itcNet.camt) + num(itcNet.samt)
        : 0);

  const postDate = toIsoDate(data.tr_dt ?? data.pmt_dt ?? data.dt ?? data.date, today);
  const refNo = String(
    data.cin ?? data.arn ?? data.refNo ?? `${body.importType}-${Date.now().toString().slice(-6)}`
  );

  const dupRefVoucher = existingVouchers.find(
    (v) => v.voucher_number.trim().toLowerCase() === refNo.slice(0, 40).trim().toLowerCase()
  );
  if (body.postMissingToBooks && portalAmount > 0 && !dupRefVoucher) {
    if (lockedUntil && postDate <= lockedUntil) {
      return NextResponse.json(
        {
          error: `SAP OB52 Period Lock: Books are frozen up to ${lockedUntil}. Cannot post ${body.importType} entry dated ${postDate}.`,
        },
        { status: 403 }
      );
    }
    const isCredit = body.importType === "CREDIT_LEDGER";
    const isCashOrPmt = body.importType === "CASH_LEDGER" || body.importType === "PAYMENT_DETAILS";
    const debitAcc = isCredit ? creditLedgerAcc : isCashOrPmt ? cashLedgerAcc : liabilityLedgerAcc;
    const creditAcc = isCredit ? liabilityLedgerAcc : bankAcc;

    const created = await db.transaction(async (tx) => {
      const [vch] = await tx
        .insert(vouchers)
        .values({
          tenant_id: body.tenantId!,
          entity_id: body.entityId!,
          voucher_type: isCashOrPmt ? "BANK" : "JOURNAL",
          voucher_number: refNo.slice(0, 40),
          posting_date: postDate,
          effective_date: postDate,
          narration: `Imported ${body.importType} from GST Portal (Ref: ${refNo})`,
          party_name: `GSTN Portal (${body.importType})`,
          party_gstin: entity.gstin || "",
          taxable_amount: "0",
          gst_amount: portalAmount.toFixed(2),
          total_amount: portalAmount.toFixed(2),
          status: "POSTED",
          created_by: user.email ?? user.id,
        })
        .returning();
      if (!vch) return null;

      await tx.insert(journalLines).values([
        {
          tenant_id: body.tenantId!,
          entity_id: body.entityId!,
          voucher_id: vch.id,
          account_id: debitAcc.id,
          line_no: 1,
          debit: portalAmount.toFixed(2),
          credit: "0",
          description: `${body.importType} Portal Sync (${refNo})`,
        },
        {
          tenant_id: body.tenantId!,
          entity_id: body.entityId!,
          voucher_id: vch.id,
          account_id: creditAcc.id,
          line_no: 2,
          debit: "0",
          credit: portalAmount.toFixed(2),
          description: `${body.importType} Contra Offset (${refNo})`,
        },
      ]);
      return vch;
    });

    if (created) {
      report.importedVouchersCount = 1;
      report.importedJournalAmount = portalAmount;
      await appendTamperEvidentAuditLog({
        tenantId: body.tenantId,
        actorUserId: user.id,
        actorEmail: user.email,
        action: "GST_LEDGER_IMPORT_POSTED",
        resourceType: "GST_IMPORT",
        resourceId: `${body.importType}:${refNo}`,
        summary: `Posted ${body.importType} portal sync ₹${portalAmount.toFixed(2)} dated ${postDate}`,
      });
    }
  }

  report.rows.push({
    refNo,
    date: postDate,
    portalAmount,
    status: report.importedVouchersCount > 0 ? "IMPORTED_TO_BOOKS" : "RECONCILED_SUMMARY",
  });

  return NextResponse.json({ ok: true, report });
}
