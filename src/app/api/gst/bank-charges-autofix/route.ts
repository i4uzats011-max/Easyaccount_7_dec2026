import { NextResponse, connection } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { chartOfAccounts, db, entities, journalLines, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";
import { matchBankChargesWithGstr2A } from "@/lib/bank-charges-2a-auto-fix";
import { pickBestTaxLedgerId } from "@/lib/tax-ledger-selector";

const bodySchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid().optional(),
  action: z.enum(["preview", "apply"]).default("preview"),
  matchKeys: z.array(z.string()).optional(),
  taxableOverrides: z.record(z.string(), z.number().nonnegative()).optional(),
});

export async function POST(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && d.entityId && access.permissions.entityId !== d.entityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }
  const scopedEntityId = access.permissions.entityId || d.entityId;

  const [entityRows, voucherRows, coaRows] = await Promise.all([
    db.select().from(entities).where(eq(entities.tenant_id, d.tenantId)),
    scopedEntityId
      ? db
          .select()
          .from(vouchers)
          .where(and(eq(vouchers.tenant_id, d.tenantId), eq(vouchers.entity_id, scopedEntityId)))
      : db.select().from(vouchers).where(eq(vouchers.tenant_id, d.tenantId)),
    scopedEntityId
      ? db
          .select()
          .from(chartOfAccounts)
          .where(and(eq(chartOfAccounts.tenant_id, d.tenantId), eq(chartOfAccounts.entity_id, scopedEntityId)))
      : db.select().from(chartOfAccounts).where(eq(chartOfAccounts.tenant_id, d.tenantId)),
  ]);

  const primaryEnt = scopedEntityId ? entityRows.find((e) => e.id === scopedEntityId) : entityRows[0];
  const postedVoucherRows = voucherRows.filter((v) => v.status === "POSTED");
  const matches = matchBankChargesWithGstr2A({
    vouchers: postedVoucherRows,
    entityGstin: primaryEnt?.gstin,
  });

  if (d.action === "preview") {
    return NextResponse.json({ ok: true, matches, totalFound: matches.length });
  }

  if (!access.permissions.canPost) {
    return NextResponse.json({ error: "Write permission required" }, { status: 403 });
  }

  const selectedKeys = d.matchKeys && d.matchKeys.length > 0 ? new Set(d.matchKeys) : null;
  const toApply = selectedKeys ? matches.filter((m) => selectedKeys.has(m.matchKey)) : matches;

  // Enforce SAP OB52 Period Lock across every targeted bank voucher before mutating GL lines
  for (const m of toApply) {
    const bankV = voucherRows.find((v) => v.id === m.bankVoucherId);
    if (!bankV) continue;
    const ent = entityRows.find((e) => e.id === bankV.entity_id);
    if (!ent) continue;
    const ef = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
    if (ef.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) && bankV.posting_date <= ef.booksLockedUntil) {
      return NextResponse.json(
        {
          error: `SAP OB52 Period Lock: Books for ${ent.name} are frozen up to ${ef.booksLockedUntil}. Bank voucher ${bankV.voucher_number} (${bankV.posting_date}) cannot be altered.`,
        },
        { status: 403 }
      );
    }
  }
  const applied: Array<{ bankVoucherNo: string; gstr2aVoucherNo: string; proposedEntrySummary: string }> = [];
  const skipped: Array<{ bankVoucherNo: string; gstr2aVoucherNo: string; reason: string }> = [];

  for (const m of toApply) {
    const bankV = voucherRows.find((v) => v.id === m.bankVoucherId);
    if (!bankV) continue;
    const entAccounts = coaRows.filter((a) => a.entity_id === bankV.entity_id);
    if (entAccounts.length === 0) continue;

    const existingLines = await db
      .select()
      .from(journalLines)
      .where(and(eq(journalLines.voucher_id, bankV.id), eq(journalLines.tenant_id, d.tenantId)));

    // Keep the exact original Credit Bank A/c ledger when present
    const origCreditBank =
      existingLines.find((l) => Number(l.credit || 0) > 0)?.account_id ||
      entAccounts.find((a) => a.account_group === "ASSET" && /\bbank\b/i.test(a.name))?.id ||
      entAccounts[0].id;

    const bankChargesExpId =
      entAccounts.find((a) => /bank\s*charges?/i.test(a.name) && a.account_group === "EXPENSE")?.id ||
      existingLines.find((l) => Number(l.debit || 0) > 0)?.account_id ||
      entAccounts.find((a) => a.account_group === "EXPENSE")?.id ||
      entAccounts[0].id;

    const cgstId = pickBestTaxLedgerId({
      accounts: entAccounts,
      isSales: false,
      isImport: false,
      isInterState: false,
      head: "CGST",
      rate: 18,
    });
    const sgstId = pickBestTaxLedgerId({
      accounts: entAccounts,
      isSales: false,
      isImport: false,
      isInterState: false,
      head: "SGST",
      rate: 18,
    });
    const igstId = pickBestTaxLedgerId({
      accounts: entAccounts,
      isSales: false,
      isImport: false,
      isInterState: true,
      head: "IGST",
      rate: 18,
    });

    const overrideTaxable = d.taxableOverrides?.[m.matchKey];
    const effectiveTaxable =
      typeof overrideTaxable === "number" && Number.isFinite(overrideTaxable) && overrideTaxable >= 0
        ? Number(overrideTaxable.toFixed(2))
        : m.taxableAmount;
    const igstAmt = Number(Number(m.igstAmount || 0).toFixed(2));
    const cgstAmt = Number(Number(m.cgstAmount || 0).toFixed(2));
    const sgstAmt = Number(Number(m.sgstAmount || 0).toFixed(2));
    const totalGst = Number((cgstAmt + sgstAmt + igstAmt).toFixed(2));
    if ((igstAmt > 0 && !igstId) || (cgstAmt > 0 && !cgstId) || (sgstAmt > 0 && !sgstId)) {
      const missingHeads = [
        igstAmt > 0 && !igstId ? "Input IGST" : "",
        cgstAmt > 0 && !cgstId ? "Input CGST" : "",
        sgstAmt > 0 && !sgstId ? "Input SGST" : "",
      ].filter(Boolean).join(", ");
      skipped.push({
        bankVoucherNo: m.bankVoucherNo,
        gstr2aVoucherNo: m.gstr2aVoucherNo,
        reason: `Missing dedicated ${missingHeads} ledger; skipped rather than booking GST into Bank Charges Expense.`,
      });
      continue;
    }
    // BRS Safety Guard: never inflate the bank statement credit amount if a ±₹50 tolerance match has GST > bank debit
    if (totalGst > m.bankGrossAmount + 0.005) {
      skipped.push({
        bankVoucherNo: m.bankVoucherNo,
        gstr2aVoucherNo: m.gstr2aVoucherNo,
        reason: `GSTR-2A GST (₹${totalGst.toFixed(2)}) exceeds bank debit (₹${m.bankGrossAmount.toFixed(2)}); skipped to preserve BRS bank balance.`,
      });
      continue;
    }
    // Dynamic Base Adjustment: GST stays fixed as per 2A; remaining bank debit goes into Bank Charges Expense!
    const bankChargesDr = Number(Math.max(0, m.bankGrossAmount - totalGst).toFixed(2));
    const nonTaxDiff = Number((bankChargesDr - effectiveTaxable).toFixed(2));

    const newLines: Array<typeof journalLines.$inferInsert> = [
      {
        tenant_id: d.tenantId,
        entity_id: bankV.entity_id,
        voucher_id: bankV.id,
        account_id: bankChargesExpId,
        line_no: 1,
        debit: bankChargesDr.toFixed(2),
        credit: "0.00",
        hsn_code: m.sacCode,
        gst_rate: totalGst > 0 ? "18.00" : "0.00",
        description: `Bank Charges (2A ${m.gstr2aVoucherNo} · Taxable ₹${effectiveTaxable.toFixed(2)}${Math.abs(nonTaxDiff) >= 0.01 ? ` · Balance/Diff ₹${nonTaxDiff.toFixed(2)}` : ""})`,
      },
    ];
    let ln = 2;
    if (igstAmt > 0) {
      newLines.push({
        tenant_id: d.tenantId,
        entity_id: bankV.entity_id,
        voucher_id: bankV.id,
        account_id: igstId,
        line_no: ln++,
        debit: igstAmt.toFixed(2),
        credit: "0.00",
        hsn_code: m.sacCode,
        gst_rate: "18.00",
        description: `Input IGST @18% on Bank Charges (2A ${m.gstr2aVoucherNo})`,
      });
    }
    if (cgstAmt > 0) {
      newLines.push({
        tenant_id: d.tenantId,
        entity_id: bankV.entity_id,
        voucher_id: bankV.id,
        account_id: cgstId,
        line_no: ln++,
        debit: cgstAmt.toFixed(2),
        credit: "0.00",
        hsn_code: m.sacCode,
        gst_rate: "9.00",
        description: `Input CGST @9% on Bank Charges (2A ${m.gstr2aVoucherNo})`,
      });
    }
    if (sgstAmt > 0) {
      newLines.push({
        tenant_id: d.tenantId,
        entity_id: bankV.entity_id,
        voucher_id: bankV.id,
        account_id: sgstId,
        line_no: ln++,
        debit: sgstAmt.toFixed(2),
        credit: "0.00",
        hsn_code: m.sacCode,
        gst_rate: "9.00",
        description: `Input SGST @9% on Bank Charges (2A ${m.gstr2aVoucherNo})`,
      });
    }
    const creditTotal = Number((bankChargesDr + totalGst).toFixed(2));
    newLines.push({
      tenant_id: d.tenantId,
      entity_id: bankV.entity_id,
      voucher_id: bankV.id,
      account_id: origCreditBank,
      line_no: ln,
      debit: "0.00",
      credit: creditTotal.toFixed(2),
      description: `To Bank Account (Auto-corrected Bank Charges + GST from 2A ${m.gstr2aVoucherNo})`,
    });

    await db.transaction(async (tx) => {
      await tx
        .delete(journalLines)
        .where(and(eq(journalLines.voucher_id, bankV.id), eq(journalLines.tenant_id, d.tenantId)));
      await tx.insert(journalLines).values(newLines);
      await tx
        .update(vouchers)
        .set({
          voucher_sub_type: "BANK_CHARGES_2A_AUTO_SPLIT",
          party_gstin: m.supplierGstin || bankV.party_gstin,
          taxable_amount: effectiveTaxable.toFixed(2),
          gst_amount: totalGst.toFixed(2),
          cgst_amount: cgstAmt.toFixed(2),
          sgst_amount: sgstAmt.toFixed(2),
          igst_amount: igstAmt.toFixed(2),
          total_amount: creditTotal.toFixed(2),
          gst_recon_status: "MATCHED",
          gst_return_section: "GSTR2A_B2B",
          narration: `${bankV.narration || "Bank Charges"} | 2A ${m.gstr2aVoucherNo} | BankChg ₹${bankChargesDr.toFixed(2)} (Taxable ₹${effectiveTaxable.toFixed(2)}) + GST ₹${totalGst.toFixed(2)} = ₹${creditTotal.toFixed(2)}`.slice(0, 500),
        })
        .where(and(eq(vouchers.id, bankV.id), eq(vouchers.tenant_id, d.tenantId)));
    });

    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      actorUserId: user.id,
      actorEmail: user.email,
      action: "BANK_CHARGES_2A_AUTO_SPLIT",
      resourceType: "VOUCHER",
      resourceId: bankV.id,
      summary: `2A Auto-Split ${m.bankVoucherNo} ↔ ${m.gstr2aVoucherNo}: BankChg ₹${bankChargesDr.toFixed(2)}, Taxable ₹${effectiveTaxable.toFixed(2)}, GST ₹${totalGst.toFixed(2)}`,
      before: { totalAmount: bankV.total_amount, reconStatus: bankV.gst_recon_status },
      after: { bankChargesDr, effectiveTaxable, totalGst, creditTotal, reconStatus: "MATCHED" },
    });

    applied.push({
      bankVoucherNo: m.bankVoucherNo,
      gstr2aVoucherNo: m.gstr2aVoucherNo,
      proposedEntrySummary: m.proposedEntrySummary,
    });
  }

  return NextResponse.json({ ok: true, appliedCount: applied.length, applied, skippedCount: skipped.length, skipped });
}
