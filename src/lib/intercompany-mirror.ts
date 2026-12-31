import "server-only";
import crypto from "crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import {
  chartOfAccounts,
  db,
  entities,
  inventoryItems,
  inventoryMovements,
  journalLines,
  voucherInventoryLines,
  vouchers,
} from "@/db";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";

/**
 * Strictly non-banking voucher types allowed for Inter-Company Mirroring.
 * Banking transactions (PAYMENT, RECEIPT, CASH_PAYMENT, CASH_RECEIPT, BANK, CONTRA)
 * are intentionally excluded per accounting policy.
 */
export const ALLOWED_MIRROR_TYPES = [
  "SALES",
  "PURCHASE",
  "CREDIT_NOTE",
  "DEBIT_NOTE",
  "JOURNAL",
] as const;

export type AllowedMirrorType = (typeof ALLOWED_MIRROR_TYPES)[number];

const ALLOWED_MIRROR_TYPE_SET = new Set<string>(ALLOWED_MIRROR_TYPES);

export function isInterCompanyMirrorEligible(srcType: string): boolean {
  return ALLOWED_MIRROR_TYPE_SET.has(String(srcType || "").trim().toUpperCase());
}

/**
 * Bill entries (Sales, Purchase, Credit Note, Debit Note) strictly require BOTH
 * an E-Way Bill number and an e-Invoice IRN before inter-company mirroring is allowed.
 * Journal vouchers do not require EWB/IRN and can be mirrored immediately.
 */
export function doesMirrorRequireEwbAndIrn(srcType: string): boolean {
  const t = String(srcType || "").trim().toUpperCase();
  return t === "SALES" || t === "PURCHASE" || t === "CREDIT_NOTE" || t === "DEBIT_NOTE";
}

export function hasCompletedEwbAndIrn(v: {
  eway_bill_no?: string | null;
  irn_no?: string | null;
}): boolean {
  return Boolean(String(v.eway_bill_no || "").trim() && String(v.irn_no || "").trim());
}

export function getMirrorTargetVoucherType(
  srcType: string
): AllowedMirrorType {
  const t = String(srcType || "").trim().toUpperCase();
  if (t === "SALES") return "PURCHASE";
  if (t === "PURCHASE") return "SALES";
  if (t === "CREDIT_NOTE") return "DEBIT_NOTE";
  if (t === "DEBIT_NOTE") return "CREDIT_NOTE";
  if (t === "JOURNAL") return "JOURNAL";
  throw new Error(
    `Inter-company mirror is strictly limited to Sales, Purchase, Credit Note, Debit Note, and Journal vouchers. "${t || "UNKNOWN"}" (Banking / Payment / Receipt / Contra / Stock) is excluded.`
  );
}

export interface InterCompanyMirrorResult {
  ok: true;
  alreadyExisted?: boolean;
  sourceVoucherId: string;
  sourceVoucherNumber: string;
  sourceVoucherType: string;
  sourceEntityCode: string;
  mirroredVoucherId: string;
  mirroredVoucherNumber: string;
  mirroredVoucherType: string;
  targetEntityId: string;
  targetEntityCode: string;
  targetEntityName: string;
  totalAmount: number;
}

function safeRateFromAmounts(taxAmt: number, taxable: number): number {
  if (taxable <= 0 || taxAmt <= 0) return 0;
  const raw = (taxAmt / taxable) * 100;
  const std = [2.5, 5, 6, 9, 12, 14, 18, 20, 28, 40];
  let best = std[0];
  for (const s of std) if (Math.abs(s - raw) < Math.abs(best - raw)) best = s;
  return Math.abs(best - raw) <= 1.2 ? best : Number(raw.toFixed(1));
}

async function ensureEntityAccount(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  params: {
    tenantId: string;
    entityId: string;
    name: string;
    accountGroup: "ASSET" | "LIABILITY" | "REVENUE" | "EXPENSE" | "EQUITY";
    subGroup: string;
    parentGroupName: string;
    glCodePrefix: string;
  }
): Promise<{ id: string; name: string }> {
  const cleanName = params.name.trim();
  const [hit] = await tx
    .select({ id: chartOfAccounts.id, name: chartOfAccounts.name })
    .from(chartOfAccounts)
    .where(
      and(
        eq(chartOfAccounts.tenant_id, params.tenantId),
        eq(chartOfAccounts.entity_id, params.entityId),
        sql`lower(trim(${chartOfAccounts.name})) = ${cleanName.toLowerCase()}`
      )
    )
    .limit(1);
  if (hit) return hit;

  const glCode = `${params.glCodePrefix}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const [created] = await tx
    .insert(chartOfAccounts)
    .values({
      tenant_id: params.tenantId,
      entity_id: params.entityId,
      gl_code: glCode,
      name: cleanName,
      account_group: params.accountGroup,
      sub_group: params.subGroup,
      parent_group_name: params.parentGroupName,
    })
    .returning({ id: chartOfAccounts.id, name: chartOfAccounts.name });
  return created;
}

async function pickUniqueMirrorVoucherNumber(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  tenantId: string,
  targetEntityId: string,
  base: string
): Promise<string> {
  const trimmedBase = base.slice(0, 60);
  const [clash] = await tx
    .select({ id: vouchers.id })
    .from(vouchers)
    .where(
      and(
        eq(vouchers.tenant_id, tenantId),
        eq(vouchers.entity_id, targetEntityId),
        eq(vouchers.voucher_number, trimmedBase)
      )
    )
    .limit(1);
  if (!clash) return trimmedBase;

  for (let i = 2; i <= 50; i++) {
    const suffix = `-M${i}`;
    const candidate = `${base.slice(0, 60 - suffix.length)}${suffix}`;
    const [c] = await tx
      .select({ id: vouchers.id })
      .from(vouchers)
      .where(
        and(
          eq(vouchers.tenant_id, tenantId),
          eq(vouchers.entity_id, targetEntityId),
          eq(vouchers.voucher_number, candidate)
        )
      )
      .limit(1);
    if (!c) return candidate;
  }
  return `${base.slice(0, 51)}-${Date.now().toString().slice(-8)}`;
}

/**
 * Creates a balanced, idempotent, loop-proof mirror voucher in a sibling subsidiary entity.
 *
 * Strictly allowed mappings (Banking / Payment / Receipt / Contra excluded):
 *   SALES        -> PURCHASE     (Dr Purchases + Dr Credit Ledger GST, Cr Supplier) | Inv IN
 *   PURCHASE     -> SALES        (Dr Debtor, Cr Sales + Cr Liability Ledger GST)    | Inv OUT
 *   CREDIT_NOTE  -> DEBIT_NOTE   (Dr Supplier, Cr Purchase Return + Cr Credit GST)  | Inv OUT
 *   DEBIT_NOTE   -> CREDIT_NOTE  (Dr Sales Return + Dr Liability GST, Cr Debtor)    | Inv IN
 *   JOURNAL      -> JOURNAL      (exact reversed Dr/Cr entries)
 */
export async function mirrorVoucherToSiblingEntity(params: {
  tenantId: string;
  sourceVoucherId: string;
  targetEntityId?: string;
  actorUserId: string;
  actorEmail: string;
}): Promise<InterCompanyMirrorResult> {
  const [src] = await db
    .select()
    .from(vouchers)
    .where(and(eq(vouchers.id, params.sourceVoucherId), eq(vouchers.tenant_id, params.tenantId)))
    .limit(1);
  if (!src) throw new Error("Source voucher not found.");

  // Enforce strict non-banking allowlist up front
  const dstType = getMirrorTargetVoucherType(src.voucher_type);

  if (String(src.status || "").toUpperCase() === "CANCELLED") {
    throw new Error("Cancelled vouchers cannot be mirrored to another subsidiary.");
  }
  if (String(src.narration || "").includes("[IC-MIRROR:")) {
    throw new Error("This voucher is already an auto-mirrored inter-company entry (reverse mirroring blocked to prevent loops).");
  }
  if (doesMirrorRequireEwbAndIrn(src.voucher_type) && !hasCompletedEwbAndIrn(src)) {
    const missing: string[] = [];
    if (!String(src.eway_bill_no || "").trim()) missing.push("E-Way Bill");
    if (!String(src.irn_no || "").trim()) missing.push("e-Invoice (IRN)");
    throw new Error(
      `Inter-company mirror for ${src.voucher_type} requires BOTH E-Way Bill and e-Invoice (IRN) first. Missing: ${missing.join(" & ")}.`
    );
  }

  const [srcEnt] = await db
    .select()
    .from(entities)
    .where(and(eq(entities.id, src.entity_id), eq(entities.tenant_id, params.tenantId)))
    .limit(1);
  if (!srcEnt) throw new Error("Source subsidiary entity not found.");

  const siblings = await db
    .select()
    .from(entities)
    .where(and(eq(entities.tenant_id, params.tenantId), ne(entities.id, src.entity_id)));

  let targetEnt = params.targetEntityId
    ? siblings.find((e) => e.id === params.targetEntityId)
    : undefined;

  if (!targetEnt && params.targetEntityId) {
    throw new Error("Target entity must be a different subsidiary company within the same tenant.");
  }

  if (!targetEnt) {
    const srcGstin = (src.party_gstin || "").trim().toUpperCase();
    const srcPartyNorm = (src.party_name || "").trim().toLowerCase();
    targetEnt =
      (srcGstin.length === 15
        ? siblings.find((e) => (e.gstin || "").trim().toUpperCase() === srcGstin)
        : undefined) ||
      (srcPartyNorm
        ? siblings.find((e) => (e.name || "").trim().toLowerCase() === srcPartyNorm)
        : undefined);
  }

  if (!targetEnt) {
    throw new Error("Matching sibling subsidiary company not found. Select a target company explicitly.");
  }

  const mirrorTag = `[IC-MIRROR:${src.id}]`;
  const [existing] = await db
    .select({
      id: vouchers.id,
      voucher_number: vouchers.voucher_number,
      voucher_type: vouchers.voucher_type,
      total_amount: vouchers.total_amount,
    })
    .from(vouchers)
    .where(
      and(
        eq(vouchers.tenant_id, params.tenantId),
        eq(vouchers.entity_id, targetEnt.id),
        sql`${vouchers.narration} LIKE ${"%" + mirrorTag + "%"}`
      )
    )
    .limit(1);

  if (existing) {
    return {
      ok: true,
      alreadyExisted: true,
      sourceVoucherId: src.id,
      sourceVoucherNumber: src.voucher_number,
      sourceVoucherType: src.voucher_type,
      sourceEntityCode: srcEnt.company_code,
      mirroredVoucherId: existing.id,
      mirroredVoucherNumber: existing.voucher_number,
      mirroredVoucherType: existing.voucher_type,
      targetEntityId: targetEnt.id,
      targetEntityCode: targetEnt.company_code,
      targetEntityName: targetEnt.name,
      totalAmount: Number(existing.total_amount || 0),
    };
  }

  const srcInvLines = await db
    .select()
    .from(voucherInventoryLines)
    .where(and(eq(voucherInventoryLines.voucher_id, src.id), eq(voucherInventoryLines.tenant_id, params.tenantId)));
  const srcJlRows = await db.execute(sql`
    SELECT jl.debit::numeric AS dr, jl.credit::numeric AS cr, jl.description,
           coa.name AS acc_name, coa.account_group, coa.sub_group, coa.parent_group_name
    FROM journal_lines jl
    JOIN chart_of_accounts coa ON coa.id = jl.account_id
    WHERE jl.voucher_id = ${src.id}::uuid AND jl.tenant_id = ${params.tenantId}::uuid
    ORDER BY jl.line_no ASC
  `);
  const jlRows = (Array.isArray(srcJlRows) ? srcJlRows : (srcJlRows as { rows?: unknown[] }).rows ?? []) as Array<Record<string, unknown>>;

  const taxable = Math.max(0, Number(src.taxable_amount || 0));
  const cgst = Math.max(0, Number(src.cgst_amount || 0));
  const sgst = Math.max(0, Number(src.sgst_amount || 0));
  const igst = Math.max(0, Number(src.igst_amount || 0));
  const cess = Math.max(0, Number(src.cess_amount || 0));
  const gstAmt = Math.max(0, Number(src.gst_amount || 0)) || cgst + sgst + igst + cess;
  const rawTotal = Math.abs(Number(src.total_amount || 0)) || taxable + gstAmt;

  if (dstType === "JOURNAL" && jlRows.length < 2) {
    throw new Error("Source Journal voucher has fewer than 2 ledger lines and cannot be safely mirrored.");
  }

  const targetEntity = targetEnt;
  const res = await db.transaction(async (tx) => {
    const mirrorVno = await pickUniqueMirrorVoucherNumber(
      tx,
      params.tenantId,
      targetEntity.id,
      `${srcEnt.company_code}-${src.voucher_number}`
    );
    const narration = `${mirrorTag} Auto-mirrored from ${srcEnt.company_code} ${src.voucher_type} ${src.voucher_number}${src.narration ? ` | ${src.narration}` : ""}`.slice(0, 500);

    const [created] = await tx
      .insert(vouchers)
      .values({
        tenant_id: params.tenantId,
        entity_id: targetEntity.id,
        counterparty_entity_id: srcEnt.id,
        voucher_number: mirrorVno,
        voucher_type: dstType,
        posting_date: src.posting_date,
        effective_date: src.effective_date || src.posting_date,
        supplier_invoice_no:
          dstType === "PURCHASE" || dstType === "DEBIT_NOTE"
            ? src.voucher_number
            : src.supplier_invoice_no || "",
        supplier_invoice_date:
          dstType === "PURCHASE" || dstType === "DEBIT_NOTE"
            ? src.posting_date
            : src.supplier_invoice_date || "",
        narration,
        party_name: srcEnt.name,
        party_gstin: srcEnt.gstin || "",
        place_of_supply: src.place_of_supply || "",
        gst_registration_type: srcEnt.gstin ? "Regular" : "Unregistered",
        taxable_amount: taxable.toFixed(2),
        gst_amount: gstAmt.toFixed(2),
        igst_amount: igst.toFixed(2),
        cgst_amount: cgst.toFixed(2),
        sgst_amount: sgst.toFixed(2),
        cess_amount: cess.toFixed(2),
        round_off_amount: Number(src.round_off_amount || 0).toFixed(2),
        total_amount: rawTotal.toFixed(2),
        currency_code: src.currency_code || "INR",
        exchange_rate: src.exchange_rate || "1",
        forex_amount: src.forex_amount || "0",
        assessable_value: src.assessable_value || "0",
        is_rcm: Boolean(src.is_rcm),
        eway_bill_no: src.eway_bill_no || "",
        eway_date: src.eway_date || "",
        eway_valid_until: src.eway_valid_until || "",
        eway_qr_payload: src.eway_qr_payload || "",
        vehicle_no: src.vehicle_no || "",
        transporter_name: src.transporter_name || "",
        transporter_id: src.transporter_id || "",
        irn_no: src.irn_no || "",
        irn_ack_no: src.irn_ack_no || "",
        irn_ack_date: src.irn_ack_date || "",
        irn_signed_qr: src.irn_signed_qr || "",
        status: "POSTED",
        created_by: params.actorEmail || params.actorUserId,
      })
      .returning();

    const linesToInsert: Array<{
      voucher_id: string;
      tenant_id: string;
      entity_id: string;
      account_id: string;
      line_no: number;
      debit: string;
      credit: string;
      description: string;
    }> = [];

    if (dstType === "JOURNAL") {
      // Exact reversed Dr/Cr mirror for Journal vouchers between subsidiaries
      let ln = 1;
      for (const r of jlRows) {
        const origDr = Number(r.dr || 0);
        const origCr = Number(r.cr || 0);
        if (origDr <= 0.005 && origCr <= 0.005) continue;
        const origName = String(r.acc_name || "Inter-Company Adjustment");
        const isPartySelf =
          origName.trim().toLowerCase() === (targetEntity.name || "").trim().toLowerCase();
        const mappedName = isPartySelf ? srcEnt.name : origName;
        const acc = await ensureEntityAccount(tx, {
          tenantId: params.tenantId,
          entityId: targetEntity.id,
          name: mappedName,
          accountGroup: (String(r.account_group || "LIABILITY") as
            | "ASSET"
            | "LIABILITY"
            | "REVENUE"
            | "EXPENSE"
            | "EQUITY"),
          subGroup: String(r.sub_group || "Inter-Company"),
          parentGroupName: String(r.parent_group_name || "Inter-Company Accounts"),
          glCodePrefix: isPartySelf ? "IC" : "GL",
        });
        linesToInsert.push({
          voucher_id: created.id,
          tenant_id: params.tenantId,
          entity_id: targetEntity.id,
          account_id: acc.id,
          line_no: ln++,
          debit: origCr.toFixed(2),
          credit: origDr.toFixed(2),
          description: `IC mirror of ${srcEnt.company_code} JOURNAL ${src.voucher_number}`,
        });
      }
    } else {
      // Double-entry side configuration (fixed accurately for CN & DN too!):
      //   PURCHASE    -> Dr Purchases + Dr Credit Ledger GST (+RO), Cr Creditor   | Inv IN
      //   SALES       -> Dr Debtor, Cr Sales + Cr Liability Ledger GST (+RO)      | Inv OUT
      //   DEBIT_NOTE  -> Dr Creditor, Cr Purchase Return + Cr Credit GST (+RO)    | Inv OUT
      //   CREDIT_NOTE -> Dr Sales Return + Dr Liability GST (+RO), Cr Debtor      | Inv IN
      const partyIsCreditor = dstType === "PURCHASE" || dstType === "DEBIT_NOTE";
      const mainAndTaxOnDebit = dstType === "PURCHASE" || dstType === "CREDIT_NOTE";
      const usesInputTaxLedger = dstType === "PURCHASE" || dstType === "DEBIT_NOTE";

      const partyAcc = await ensureEntityAccount(tx, {
        tenantId: params.tenantId,
        entityId: targetEntity.id,
        name: srcEnt.name,
        accountGroup: partyIsCreditor ? "LIABILITY" : "ASSET",
        subGroup: partyIsCreditor ? "Sundry Creditors" : "Sundry Debtors",
        parentGroupName: partyIsCreditor ? "Sundry Creditors" : "Sundry Debtors",
        glCodePrefix: partyIsCreditor ? "CR" : "DR",
      });

      const mainAccSpec =
        dstType === "PURCHASE"
          ? { name: "Inter-Company Purchases", grp: "EXPENSE" as const, sub: "Purchase Accounts", pfx: "PUR" }
          : dstType === "DEBIT_NOTE"
            ? { name: "Inter-Company Purchase Returns", grp: "EXPENSE" as const, sub: "Purchase Accounts", pfx: "PRET" }
            : dstType === "CREDIT_NOTE"
              ? { name: "Inter-Company Sales Returns", grp: "REVENUE" as const, sub: "Sales Accounts", pfx: "SRET" }
              : { name: "Inter-Company Sales", grp: "REVENUE" as const, sub: "Sales Accounts", pfx: "SLS" };

      const mainAcc = await ensureEntityAccount(tx, {
        tenantId: params.tenantId,
        entityId: targetEntity.id,
        name: mainAccSpec.name,
        accountGroup: mainAccSpec.grp,
        subGroup: mainAccSpec.sub,
        parentGroupName: mainAccSpec.sub,
        glCodePrefix: mainAccSpec.pfx,
      });

      const baseTaxable = taxable > 0 ? taxable : Math.max(0, rawTotal - gstAmt);
      const effectiveTotal = Number((baseTaxable + cgst + sgst + igst + cess).toFixed(2));
      const roundDiff = Number((rawTotal - effectiveTotal).toFixed(2));
      let ln = 1;

      linesToInsert.push({
        voucher_id: created.id,
        tenant_id: params.tenantId,
        entity_id: targetEntity.id,
        account_id: mainAcc.id,
        line_no: ln++,
        debit: mainAndTaxOnDebit ? baseTaxable.toFixed(2) : "0.00",
        credit: mainAndTaxOnDebit ? "0.00" : baseTaxable.toFixed(2),
        description: `IC ${dstType} from ${srcEnt.company_code} (${src.voucher_number})`,
      });

      const taxPrefix = usesInputTaxLedger ? "Credit Ledger" : "Liability Ledger";
      const taxLegs: Array<[string, number]> = [
        [`${taxPrefix} CGST ${safeRateFromAmounts(cgst, baseTaxable)}%`, cgst],
        [`${taxPrefix} SGST ${safeRateFromAmounts(sgst, baseTaxable)}%`, sgst],
        [`${taxPrefix} IGST ${safeRateFromAmounts(igst, baseTaxable)}%`, igst],
        [`${taxPrefix} CESS`, cess],
      ];
      for (const [tName, tAmt] of taxLegs) {
        if (tAmt <= 0.005) continue;
        const tAcc = await ensureEntityAccount(tx, {
          tenantId: params.tenantId,
          entityId: targetEntity.id,
          name: tName,
          accountGroup: usesInputTaxLedger ? "ASSET" : "LIABILITY",
          subGroup: "Duties & Taxes",
          parentGroupName: "Duties & Taxes",
          glCodePrefix: usesInputTaxLedger ? "ITC" : "GST",
        });
        linesToInsert.push({
          voucher_id: created.id,
          tenant_id: params.tenantId,
          entity_id: targetEntity.id,
          account_id: tAcc.id,
          line_no: ln++,
          debit: mainAndTaxOnDebit ? tAmt.toFixed(2) : "0.00",
          credit: mainAndTaxOnDebit ? "0.00" : tAmt.toFixed(2),
          description: tName,
        });
      }

      if (Math.abs(roundDiff) >= 0.01) {
        const roAcc = await ensureEntityAccount(tx, {
          tenantId: params.tenantId,
          entityId: targetEntity.id,
          name: "Round Off",
          accountGroup: "EXPENSE",
          subGroup: "Indirect Expenses",
          parentGroupName: "Indirect Expenses",
          glCodePrefix: "RO",
        });
        const roDr = mainAndTaxOnDebit
          ? roundDiff > 0 ? roundDiff : 0
          : roundDiff < 0 ? Math.abs(roundDiff) : 0;
        const roCr = mainAndTaxOnDebit
          ? roundDiff < 0 ? Math.abs(roundDiff) : 0
          : roundDiff > 0 ? roundDiff : 0;
        linesToInsert.push({
          voucher_id: created.id,
          tenant_id: params.tenantId,
          entity_id: targetEntity.id,
          account_id: roAcc.id,
          line_no: ln++,
          debit: roDr.toFixed(2),
          credit: roCr.toFixed(2),
          description: "Round Off",
        });
      }

      linesToInsert.push({
        voucher_id: created.id,
        tenant_id: params.tenantId,
        entity_id: targetEntity.id,
        account_id: partyAcc.id,
        line_no: ln++,
        debit: mainAndTaxOnDebit ? "0.00" : rawTotal.toFixed(2),
        credit: mainAndTaxOnDebit ? rawTotal.toFixed(2) : "0.00",
        description: `Inter-company party ${srcEnt.company_code}`,
      });
    }

    // Strict double-entry guard: refuse to persist any unbalanced mirror voucher
    const sumDr = linesToInsert.reduce((s, l) => s + Number(l.debit || 0), 0);
    const sumCr = linesToInsert.reduce((s, l) => s + Number(l.credit || 0), 0);
    if (linesToInsert.length < 2 || Math.abs(sumDr - sumCr) > 0.05) {
      throw new Error(
        `Mirror double-entry guard rejected unbalanced entry (Dr ₹${sumDr.toFixed(2)} vs Cr ₹${sumCr.toFixed(2)}).`
      );
    }

    await tx.insert(journalLines).values(linesToInsert);

    if (srcInvLines.length > 0 && dstType !== "JOURNAL") {
      const runningStock = new Map<string, { qty: number; avg: number }>();
      const invDir: "IN" | "OUT" =
        dstType === "PURCHASE" || dstType === "CREDIT_NOTE" ? "IN" : "OUT";
      const invRowsToInsert: Array<typeof voucherInventoryLines.$inferInsert> = [];
      const movRowsToInsert: Array<typeof inventoryMovements.$inferInsert> = [];

      for (let idx = 0; idx < srcInvLines.length; idx++) {
        const il = srcInvLines[idx];
        const cleanItemName = String(il.item_name || "Stock Item").trim();
        let [targetItem] = await tx
          .select()
          .from(inventoryItems)
          .where(
            and(
              eq(inventoryItems.tenant_id, params.tenantId),
              eq(inventoryItems.entity_id, targetEntity.id),
              sql`lower(trim(${inventoryItems.name})) = ${cleanItemName.toLowerCase()}`
            )
          )
          .limit(1);

        if (!targetItem) {
          let srcItemMeta: typeof inventoryItems.$inferSelect | undefined;
          if (il.item_id) {
            [srcItemMeta] = await tx
              .select()
              .from(inventoryItems)
              .where(
                and(
                  eq(inventoryItems.tenant_id, params.tenantId),
                  eq(inventoryItems.id, il.item_id)
                )
              )
              .limit(1);
          }
          const skuSuffix = crypto.randomBytes(3).toString("hex").toUpperCase();
          const [createdItem] = await tx
            .insert(inventoryItems)
            .values({
              tenant_id: params.tenantId,
              entity_id: targetEntity.id,
              sku: `IC-${skuSuffix}`,
              name: srcItemMeta?.name || cleanItemName,
              stock_group_name: srcItemMeta?.stock_group_name || "",
              stock_category_name: srcItemMeta?.stock_category_name || "",
              hsn_code: il.hsn_code || srcItemMeta?.hsn_code || "",
              gst_rate: il.gst_rate || srcItemMeta?.gst_rate || "18.00",
              unit: (il.unit_code || srcItemMeta?.unit || "NOS").trim().toUpperCase(),
              conversion_numerator: srcItemMeta?.conversion_numerator || "1.0000",
              conversion_denominator: srcItemMeta?.conversion_denominator || "1.0000",
              qty_on_hand: "0", // Never copy sibling qty — movement below posts exact mirror delta
              avg_cost: Math.max(0, Number(il.rate || srcItemMeta?.avg_cost || 0)).toFixed(4),
              is_unit_locked: true,
              effective_from: src.posting_date,
              tally_original_name: srcItemMeta?.tally_original_name || cleanItemName,
            })
            .returning();
          targetItem = createdItem;
        }

        const effQty = Math.abs(Number(il.qty || 0));
        const effAltQty = Math.abs(Number(il.alt_qty || 0));
        const taxableLine = Math.abs(Number(il.taxable_amount || 0));
        const rawUnitCost =
          effQty > 0 && taxableLine > 0
            ? Number((taxableLine / effQty).toFixed(4))
            : Math.max(0, Number(il.rate || 0));

        if (targetItem && effQty > 0) {
          const cur = runningStock.get(targetItem.id) ?? {
            qty: Number(targetItem.qty_on_hand || 0),
            avg: Number(targetItem.avg_cost || 0),
          };
          // AS-2: Sales returns (CREDIT_NOTE) restore carrying avg_cost when known
          const isSalesReturnIn = dstType === "CREDIT_NOTE" && invDir === "IN";
          const effUnitCost = isSalesReturnIn && cur.avg > 0 ? cur.avg : rawUnitCost;
          let nextQty = cur.qty;
          let nextAvg = cur.avg;
          if (invDir === "IN") {
            const posCur = Math.max(0, cur.qty);
            nextQty = cur.qty + effQty;
            const denom = posCur + effQty;
            if (!isSalesReturnIn && denom > 0 && effUnitCost > 0) {
              nextAvg = (posCur * cur.avg + effQty * effUnitCost) / denom;
            } else if (isSalesReturnIn && cur.avg <= 0 && effUnitCost > 0) {
              nextAvg = effUnitCost;
            }
          } else {
            nextQty = cur.qty - effQty;
          }
          runningStock.set(targetItem.id, { qty: nextQty, avg: Math.max(0, nextAvg) });

          await tx
            .update(inventoryItems)
            .set({
              qty_on_hand: nextQty.toFixed(4),
              avg_cost: Math.max(0, nextAvg).toFixed(4),
              is_unit_locked: true,
            })
            .where(
              and(
                eq(inventoryItems.id, targetItem.id),
                eq(inventoryItems.tenant_id, params.tenantId)
              )
            );

          movRowsToInsert.push({
            tenant_id: params.tenantId,
            entity_id: targetEntity.id,
            item_id: targetItem.id,
            voucher_id: created.id,
            godown_name: "Main Location",
            batch_name: il.batch_name || "Primary Batch",
            movement_type: invDir === "IN" ? "INWARD" : "OUTWARD",
            unit_code: (il.unit_code || targetItem.unit || "NOS").trim().toUpperCase(),
            qty: effQty.toFixed(4),
            alt_qty: effAltQty.toFixed(4),
            alt_unit_code: (il.alt_unit_code || "").trim().toUpperCase(),
            unit_cost: Math.max(0, effUnitCost).toFixed(4),
            rate_unit_code: (il.rate_unit_code || il.unit_code || targetItem.unit || "NOS").trim().toUpperCase(),
            total_value: (
              isSalesReturnIn && cur.avg > 0 ? effQty * effUnitCost : taxableLine || effQty * effUnitCost
            ).toFixed(2),
            currency_code: il.currency_code || "INR",
            exchange_rate: il.exchange_rate || "1",
            forex_amount: il.forex_amount || "0",
            assessable_value: il.assessable_value || "0",
            movement_date: src.posting_date,
            reference_note: `IC Mirror from ${srcEnt.company_code} ${src.voucher_type} ${src.voucher_number}`,
          });
        }

        invRowsToInsert.push({
          voucher_id: created.id,
          tenant_id: params.tenantId,
          entity_id: targetEntity.id,
          item_id: targetItem?.id ?? null,
          line_no: idx + 1,
          item_name: cleanItemName,
          godown_name: "Main Location",
          batch_name: il.batch_name || "Primary Batch",
          entry_direction: invDir,
          hsn_code: il.hsn_code || "",
          gst_rate: il.gst_rate,
          qty: il.qty,
          billed_qty: il.billed_qty,
          unit_code: il.unit_code,
          alt_qty: il.alt_qty,
          alt_unit_code: il.alt_unit_code,
          rate: il.rate,
          rate_unit_code: il.rate_unit_code,
          discount_pct: il.discount_pct,
          taxable_amount: il.taxable_amount,
          assessable_value: il.assessable_value,
          currency_code: il.currency_code,
          exchange_rate: il.exchange_rate,
          forex_amount: il.forex_amount,
        });
      }

      if (invRowsToInsert.length > 0) {
        await tx.insert(voucherInventoryLines).values(invRowsToInsert);
      }
      if (movRowsToInsert.length > 0) {
        await tx.insert(inventoryMovements).values(movRowsToInsert);
      }
    }

    return created;
  });

  await appendTamperEvidentAuditLog({
    tenantId: params.tenantId,
    entityId: targetEntity.id,
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
    action: "INTERCOMPANY_MIRROR_CREATED",
    resourceType: "vouchers",
    resourceId: res.id,
    voucherNumber: res.voucher_number,
    partyName: srcEnt.name,
    summary: `Mirrored ${src.voucher_type} ${src.voucher_number} (${srcEnt.company_code}) → ${dstType} ${res.voucher_number} (${targetEntity.company_code}) for ₹${rawTotal.toFixed(2)}`,
    after: { sourceVoucherId: src.id, targetEntityId: targetEntity.id, dstType, totalAmount: rawTotal },
  });

  return {
    ok: true,
    sourceVoucherId: src.id,
    sourceVoucherNumber: src.voucher_number,
    sourceVoucherType: src.voucher_type,
    sourceEntityCode: srcEnt.company_code,
    mirroredVoucherId: res.id,
    mirroredVoucherNumber: res.voucher_number,
    mirroredVoucherType: dstType,
    targetEntityId: targetEntity.id,
    targetEntityCode: targetEntity.company_code,
    targetEntityName: targetEntity.name,
    totalAmount: rawTotal,
  };
}

/**
 * Called after E-Way Bill / e-Invoice / logistics updates on a voucher:
 * 1) If an inter-company mirror already exists (`[IC-MIRROR:<id>]`), syncs EWB/IRN/vehicle fields onto it.
 * 2) If no mirror exists yet, the source is an eligible non-bank POSTED bill between subsidiaries,
 *    and BOTH E-Way Bill and e-Invoice (IRN) are now present, automatically creates the mirror entry.
 */
export async function syncOrAutoMirrorAfterEwbIrn(params: {
  tenantId: string;
  sourceVoucherId: string;
  actorUserId: string;
  actorEmail: string;
}): Promise<{
  syncedExisting: boolean;
  autoMirrored?: InterCompanyMirrorResult;
  skippedReason?: string;
}> {
  const [src] = await db
    .select()
    .from(vouchers)
    .where(and(eq(vouchers.id, params.sourceVoucherId), eq(vouchers.tenant_id, params.tenantId)))
    .limit(1);
  if (!src) return { syncedExisting: false, skippedReason: "source_not_found" };
  if (String(src.narration || "").includes("[IC-MIRROR:")) {
    return { syncedExisting: false, skippedReason: "already_a_mirror" };
  }
  if (!isInterCompanyMirrorEligible(src.voucher_type)) {
    return { syncedExisting: false, skippedReason: "type_excluded" };
  }

  const mirrorTag = `[IC-MIRROR:${src.id}]`;
  const [existingMirror] = await db
    .select({ id: vouchers.id })
    .from(vouchers)
    .where(and(eq(vouchers.tenant_id, params.tenantId), sql`${vouchers.narration} LIKE ${"%" + mirrorTag + "%"}`))
    .limit(1);

  if (existingMirror) {
    await db
      .update(vouchers)
      .set({
        eway_bill_no: src.eway_bill_no || "",
        eway_date: src.eway_date || "",
        eway_valid_until: src.eway_valid_until || "",
        eway_qr_payload: src.eway_qr_payload || "",
        vehicle_no: src.vehicle_no || "",
        transporter_name: src.transporter_name || "",
        transporter_id: src.transporter_id || "",
        irn_no: src.irn_no || "",
        irn_ack_no: src.irn_ack_no || "",
        irn_ack_date: src.irn_ack_date || "",
        irn_signed_qr: src.irn_signed_qr || "",
      })
      .where(and(eq(vouchers.id, existingMirror.id), eq(vouchers.tenant_id, params.tenantId)));
    return { syncedExisting: true };
  }

  if (String(src.status || "").toUpperCase() !== "POSTED") {
    return { syncedExisting: false, skippedReason: "not_posted" };
  }
  if (doesMirrorRequireEwbAndIrn(src.voucher_type) && !hasCompletedEwbAndIrn(src)) {
    return { syncedExisting: false, skippedReason: "pending_ewb_and_irn" };
  }

  // Only auto-mirror when counterparty unambiguously matches a sibling subsidiary (by GSTIN or exact Name)
  const siblings = await db
    .select({ id: entities.id, name: entities.name, gstin: entities.gstin })
    .from(entities)
    .where(and(eq(entities.tenant_id, params.tenantId), ne(entities.id, src.entity_id)));

  const srcGstin = (src.party_gstin || "").trim().toUpperCase();
  const srcPartyNorm = (src.party_name || "").trim().toLowerCase();
  const matched =
    (srcGstin.length === 15
      ? siblings.find((e) => (e.gstin || "").trim().toUpperCase() === srcGstin)
      : undefined) ||
    (srcPartyNorm
      ? siblings.find((e) => (e.name || "").trim().toLowerCase() === srcPartyNorm)
      : undefined);

  if (!matched) {
    return { syncedExisting: false, skippedReason: "no_matching_subsidiary" };
  }

  const autoMirrored = await mirrorVoucherToSiblingEntity({
    tenantId: params.tenantId,
    sourceVoucherId: src.id,
    targetEntityId: matched.id,
    actorUserId: params.actorUserId,
    actorEmail: params.actorEmail,
  });
  return { syncedExisting: false, autoMirrored };
}

export interface IcMirrorStatus {
  state: "IS_MIRROR" | "MIRRORED" | "READY" | "PENDING_EWB_IRN";
  sourceVoucherId?: string;
  targetEntityId?: string;
  targetEntityCode?: string;
  targetEntityName?: string;
  mirrorVoucherId?: string;
  mirrorVoucherNumber?: string;
  mirrorVoucherType?: string;
  requiresEwbAndIrn?: boolean;
  hasEwayBill?: boolean;
  hasIrn?: boolean;
  missingDocs?: string[];
  matchKind?: "EXACT_TAG" | "COUNTERPART_BILL";
}

function getOppositeMatchType(srcType: string): AllowedMirrorType | null {
  const t = String(srcType || "").trim().toUpperCase();
  if (t === "SALES") return "PURCHASE";
  if (t === "PURCHASE") return "SALES";
  if (t === "CREDIT_NOTE") return "DEBIT_NOTE";
  if (t === "DEBIT_NOTE") return "CREDIT_NOTE";
  if (t === "JOURNAL") return "JOURNAL";
  return null;
}

/**
 * Computes live inter-company mirror status for a batch of voucher rows (register page or single drilldown).
 * Returns entries ONLY for vouchers that are already an `[IC-MIRROR:...]` entry or match a sibling subsidiary
 * (excluding banking / non-eligible / cancelled vouchers).
 */
export async function computeIcMirrorStatuses(
  tenantId: string,
  rows: Array<{
    id: string;
    entity_id: string;
    voucher_type: string;
    posting_date: string;
    total_amount: string | number;
    party_name?: string | null;
    party_gstin?: string | null;
    narration?: string | null;
    status?: string | null;
    eway_bill_no?: string | null;
    irn_no?: string | null;
  }>
): Promise<Map<string, IcMirrorStatus>> {
  const result = new Map<string, IcMirrorStatus>();
  if (!rows.length) return result;

  const tenantEntities = await db
    .select({
      id: entities.id,
      company_code: entities.company_code,
      name: entities.name,
      gstin: entities.gstin,
    })
    .from(entities)
    .where(eq(entities.tenant_id, tenantId));

  if (tenantEntities.length < 2) return result;

  type Candidate = {
    row: (typeof rows)[number];
    target: (typeof tenantEntities)[number];
    oppType: AllowedMirrorType;
    amt: number;
    dateStr: string;
  };
  const candidates: Candidate[] = [];

  for (const r of rows) {
    const narr = String(r.narration || "");
    const tagMatch = narr.match(/\[IC-MIRROR:([0-9a-f-]{36})\]/i);
    if (tagMatch) {
      result.set(r.id, {
        state: "IS_MIRROR",
        sourceVoucherId: tagMatch[1],
        matchKind: "EXACT_TAG",
      });
      continue;
    }
    if (String(r.status || "").toUpperCase() === "CANCELLED") continue;
    const oppType = getOppositeMatchType(r.voucher_type);
    if (!oppType) continue;

    const srcGstin = String(r.party_gstin || "").trim().toUpperCase();
    const srcName = String(r.party_name || "").trim().toLowerCase();
    const matched =
      (srcGstin.length === 15
        ? tenantEntities.find((e) => e.id !== r.entity_id && String(e.gstin || "").trim().toUpperCase() === srcGstin)
        : undefined) ||
      (srcName
        ? tenantEntities.find((e) => e.id !== r.entity_id && String(e.name || "").trim().toLowerCase() === srcName)
        : undefined);
    if (!matched) continue;

    candidates.push({
      row: r,
      target: matched,
      oppType,
      amt: Math.abs(Number(r.total_amount || 0)),
      dateStr: String(r.posting_date || "").slice(0, 10),
    });
  }

  if (!candidates.length) return result;

  // 1) Exact [IC-MIRROR:<srcId>] matches across tenant in one batched query
  const likeConds = candidates.map((c) => sql`v.narration LIKE ${`%[IC-MIRROR:${c.row.id}]%`}`);
  const exactRes = await db.execute(sql`
    SELECT v.id, v.entity_id, v.voucher_number, v.voucher_type, v.narration
    FROM vouchers v
    WHERE v.tenant_id = ${tenantId}::uuid
      AND v.status != 'CANCELLED'
      AND v.narration LIKE '%[IC-MIRROR:%'
      AND (${sql.join(likeConds, sql` OR `)})
  `);
  const exactRows = (Array.isArray(exactRes) ? exactRes : (exactRes as { rows?: unknown[] }).rows ?? []) as Array<{
    id: string;
    entity_id: string;
    voucher_number: string;
    voucher_type: string;
    narration: string;
  }>;

  const exactBySrc = new Map<string, (typeof exactRows)[number]>();
  for (const er of exactRows) {
    const m = String(er.narration || "").match(/\[IC-MIRROR:([0-9a-f-]{36})\]/i);
    if (m && !exactBySrc.has(m[1])) exactBySrc.set(m[1], er);
  }

  // 2) Counterpart historical bill / journal detection (so already-imported Tally pairs show Mirrored ✓)
  const unmatched = candidates.filter((c) => !exactBySrc.has(c.row.id));
  const counterpartBySrc = new Map<
    string,
    { id: string; voucher_number: string; voucher_type: string }
  >();
  if (unmatched.length > 0) {
    const cpConds = unmatched.map((c) => {
      const dayWindow = c.oppType === "JOURNAL" ? 0 : 7;
      return sql`(v.entity_id = ${c.target.id}::uuid AND v.voucher_type = ${c.oppType} AND abs(v.total_amount::numeric - ${c.amt}) <= 1.00 AND abs(v.posting_date::date - ${c.dateStr}::date) <= ${dayWindow})`;
    });
    const cpRes = await db.execute(sql`
      SELECT v.id, v.entity_id, v.voucher_type, v.voucher_number, v.posting_date, v.total_amount::numeric AS amt
      FROM vouchers v
      WHERE v.tenant_id = ${tenantId}::uuid
        AND v.status != 'CANCELLED'
        AND (${sql.join(cpConds, sql` OR `)})
    `);
    const cpRows = (Array.isArray(cpRes) ? cpRes : (cpRes as { rows?: unknown[] }).rows ?? []) as Array<{
      id: string;
      entity_id: string;
      voucher_type: string;
      voucher_number: string;
      posting_date: string;
      amt: string | number;
    }>;
    for (const c of unmatched) {
      const dayWindow = c.oppType === "JOURNAL" ? 0 : 7;
      const cMs = Date.parse(c.dateStr);
      const hit = cpRows.find((r) => {
        if (r.entity_id !== c.target.id || r.voucher_type !== c.oppType) return false;
        if (Math.abs(Number(r.amt || 0) - c.amt) > 1.0) return false;
        const rMs = Date.parse(String(r.posting_date || "").slice(0, 10));
        if (!Number.isFinite(cMs) || !Number.isFinite(rMs)) return false;
        return Math.abs(rMs - cMs) / 86400000 <= dayWindow + 0.01;
      });
      if (hit) {
        counterpartBySrc.set(c.row.id, {
          id: hit.id,
          voucher_number: hit.voucher_number,
          voucher_type: hit.voucher_type,
        });
      }
    }
  }

  for (const c of candidates) {
    const exact = exactBySrc.get(c.row.id);
    if (exact) {
      result.set(c.row.id, {
        state: "MIRRORED",
        targetEntityId: c.target.id,
        targetEntityCode: c.target.company_code,
        targetEntityName: c.target.name,
        mirrorVoucherId: exact.id,
        mirrorVoucherNumber: exact.voucher_number,
        mirrorVoucherType: exact.voucher_type,
        matchKind: "EXACT_TAG",
      });
      continue;
    }
    const cp = counterpartBySrc.get(c.row.id);
    if (cp) {
      result.set(c.row.id, {
        state: "MIRRORED",
        targetEntityId: c.target.id,
        targetEntityCode: c.target.company_code,
        targetEntityName: c.target.name,
        mirrorVoucherId: cp.id,
        mirrorVoucherNumber: cp.voucher_number,
        mirrorVoucherType: cp.voucher_type,
        matchKind: "COUNTERPART_BILL",
      });
      continue;
    }
    const requiresEwbAndIrn = doesMirrorRequireEwbAndIrn(c.row.voucher_type);
    const hasEwayBill = Boolean(String(c.row.eway_bill_no || "").trim());
    const hasIrn = Boolean(String(c.row.irn_no || "").trim());
    const missingDocs: string[] = [];
    if (requiresEwbAndIrn) {
      if (!hasEwayBill) missingDocs.push("E-Way Bill");
      if (!hasIrn) missingDocs.push("e-Invoice (IRN)");
    }
    result.set(c.row.id, {
      state: missingDocs.length > 0 ? "PENDING_EWB_IRN" : "READY",
      targetEntityId: c.target.id,
      targetEntityCode: c.target.company_code,
      targetEntityName: c.target.name,
      requiresEwbAndIrn,
      hasEwayBill,
      hasIrn,
      missingDocs,
    });
  }

  return result;
}
