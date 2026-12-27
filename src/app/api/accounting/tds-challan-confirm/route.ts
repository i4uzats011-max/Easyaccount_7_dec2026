import { NextResponse, connection } from "next/server";
import { and, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { z } from "zod";
import { chartOfAccounts, db, entities, journalLines, partyProfiles, tdsChallans, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";
import { resolvePanFromInputs } from "@/lib/gstin-utils";

const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function inferTdsSectionFromBill(v: {
  voucher_type: string;
  party_name?: string | null;
  narration?: string | null;
  is_import?: boolean | null;
  taxable_amount?: string | number | null;
}): { sectionCode: string; formType: "26Q" | "24Q" | "27Q" | "27EQ"; defaultRate: number } | null {
  const txt = `${v.party_name || ""} ${v.narration || ""}`;
  const amt = Math.abs(Number(v.taxable_amount || 0));
  if (v.is_import && /\b(service|royalty|technical|fee|software|consulting)\b/i.test(txt)) {
    return { sectionCode: "195", formType: "27Q", defaultRate: 10 };
  }
  if (/\b(salary|payroll|wages)\b/i.test(txt)) {
    return { sectionCode: "192", formType: "24Q", defaultRate: 10 };
  }
  if (/\b(rent|lease)\b/i.test(txt)) {
    return { sectionCode: "194I", formType: "26Q", defaultRate: 10 };
  }
  if (/\b(legal|advocate|audit|ca\s*fee|consult|professional|technical|software|architect)\b/i.test(txt)) {
    return { sectionCode: "194J", formType: "26Q", defaultRate: 10 };
  }
  if (/\b(commission|brokerage)\b/i.test(txt)) {
    return { sectionCode: "194H", formType: "26Q", defaultRate: 2 };
  }
  if (/\b(contract|freight|transport|gta|job\s*work|security|manpower)\b/i.test(txt)) {
    return { sectionCode: "194C", formType: "26Q", defaultRate: 2 };
  }
  if (/\b(interest|loan\s*int)\b/i.test(txt)) {
    return { sectionCode: "194A", formType: "26Q", defaultRate: 10 };
  }
  if (v.voucher_type === "PURCHASE" && amt > 5_000_000) {
    return { sectionCode: "194Q", formType: "26Q", defaultRate: 0.1 };
  }
  return null;
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const entityId = url.searchParams.get("entityId");
  const istMonth = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
  const month = url.searchParams.get("month") || istMonth;
  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : istMonth;
  const [yrStr, moStr] = validMonth.split("-");
  const lastDay = new Date(Date.UTC(Number(yrStr), Number(moStr), 0)).getUTCDate();
  const monthStart = `${validMonth}-01`;
  const monthEnd = `${validMonth}-${String(lastDay).padStart(2, "0")}`;

  const branchEntityId = access.permissions.entityId;
  if (branchEntityId && entityId && entityId !== "ALL" && entityId !== branchEntityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  const scopedEntityId = branchEntityId || (entityId && entityId !== "ALL" ? entityId : "");
  const vConds = [
    eq(vouchers.tenant_id, tenantId),
    eq(vouchers.status, "POSTED"),
    gte(vouchers.posting_date, monthStart),
    lte(vouchers.posting_date, monthEnd),
    inArray(vouchers.voucher_type, ["PURCHASE", "EXPENSE", "JOURNAL", "PAYROLL"]),
  ];
  if (scopedEntityId) vConds.push(eq(vouchers.entity_id, scopedEntityId));

  const [monthVouchers, pRows, existingChallans] = await Promise.all([
    db.select().from(vouchers).where(and(...vConds)),
    db
      .select()
      .from(partyProfiles)
      .where(
        scopedEntityId
          ? and(eq(partyProfiles.tenant_id, tenantId), or(eq(partyProfiles.entity_id, scopedEntityId), isNull(partyProfiles.entity_id)))
          : eq(partyProfiles.tenant_id, tenantId)
      ),
    db
      .select()
      .from(tdsChallans)
      .where(scopedEntityId ? and(eq(tdsChallans.tenant_id, tenantId), eq(tdsChallans.entity_id, scopedEntityId)) : eq(tdsChallans.tenant_id, tenantId)),
  ]);

  const partyByName = new Map(pRows.map((p) => [p.name.trim().toLowerCase(), p]));

  const drafts: Array<{
    voucherId: string;
    voucherNo: string;
    postingDate: string;
    entityId: string;
    partyName: string;
    pan: string;
    panValid: boolean;
    sectionCode: string;
    formType: "26Q" | "24Q" | "27Q" | "27EQ";
    baseAmount: number;
    tdsRatePct: number;
    tdsAmount: number;
    sec206aaTriggered: boolean;
  }> = [];

  for (const v of monthVouchers) {
    if (Number(v.tds_amount || 0) > 0 || (v.voucher_sub_type || "").startsWith("TDS_CHALLAN_")) continue;
    const inferred = inferTdsSectionFromBill(v);
    if (!inferred) continue;
    const baseAmount = Math.abs(Number(v.taxable_amount || v.total_amount || 0));
    if (baseAmount <= 0) continue;
    const pName = (v.party_name || "Deductee").trim();
    const prof = partyByName.get(pName.toLowerCase());
    const pan = resolvePanFromInputs(prof?.pan || "", v.party_gstin || "");
    const panValid = PAN_RE.test(pan);
    // Sec 194C individual (PAN 4th char P/H) = 1%, Company/Firm = 2%; Missing PAN = 20% u/s 206AA / 397(2) (5% cap u/s 194Q)
    let rate = inferred.defaultRate;
    if (inferred.sectionCode === "194C" && panValid && /^[PH]$/i.test(pan[3])) rate = 1;
    const sec206aaTriggered = !panValid;
    if (sec206aaTriggered) rate = inferred.sectionCode === "194Q" ? 5 : 20;
    const tdsAmount = Number(((baseAmount * rate) / 100).toFixed(2));
    drafts.push({
      voucherId: v.id,
      voucherNo: v.voucher_number,
      postingDate: v.posting_date,
      entityId: v.entity_id,
      partyName: pName,
      pan,
      panValid,
      sectionCode: inferred.sectionCode,
      formType: inferred.formType,
      baseAmount,
      tdsRatePct: rate,
      tdsAmount,
      sec206aaTriggered,
    });
  }

  return NextResponse.json({
    ok: true,
    month: validMonth,
    drafts,
    existingChallans: existingChallans.slice(0, 50),
  });
}

const confirmSchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  sectionCode: z.string().min(2).max(16),
  bsrCode: z.string().regex(/^\d{7}$/, "BSR Code must be 7 digits"),
  challanSerialNo: z.string().min(1).max(20),
  challanDate: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/)
    .refine((s) => {
      const [y, m, day] = s.split("-").map(Number);
      const dt = new Date(Date.UTC(y, m - 1, day));
      return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === day;
    }, "Invalid calendar date"),
  items: z
    .array(
      z.object({
        voucherId: z.string().uuid().optional(),
        partyName: z.string().min(1).max(160),
        pan: z.string().max(16).optional().default(""),
        baseAmount: z.number().positive(),
        tdsRatePct: z.number().min(0).max(40),
        tdsAmount: z.number().positive(),
      })
    )
    .min(1),
});

export async function POST(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const raw = await request.json().catch(() => null);
  const parsed = confirmSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canPost) {
    return NextResponse.json({ error: "Write permission required" }, { status: 403 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== d.entityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  if (d.items.some((it) => it.tdsAmount > it.baseAmount)) {
    return NextResponse.json({ error: "TDS amount cannot exceed base amount." }, { status: 400 });
  }

  const [entRow] = await db
    .select({ name: entities.name, feature_flags: entities.feature_flags, is_gst_registered: entities.is_gst_registered })
    .from(entities)
    .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)))
    .limit(1);
  if (!entRow) {
    return NextResponse.json({ error: "Entity not found in tenant" }, { status: 404 });
  }
  const ef = parseEntityFeatures(entRow.feature_flags, entRow.is_gst_registered);
  if (ef.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) && d.challanDate <= ef.booksLockedUntil) {
    return NextResponse.json(
      { error: `SAP OB52 Period Lock: Books for ${entRow.name} are frozen up to ${ef.booksLockedUntil}. Unlock in OB52 before posting TDS challan dated ${d.challanDate}.` },
      { status: 403 }
    );
  }

  const coa = await db
    .select()
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.tenant_id, d.tenantId), eq(chartOfAccounts.entity_id, d.entityId)));
  if (coa.length === 0) return NextResponse.json({ error: "No GL accounts found for entity" }, { status: 400 });

  const escapedSec = d.sectionCode.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const secRx = new RegExp(`tds.*\\b${escapedSec}\\b|\\b${escapedSec}\\b.*tds`, "i");
  const tdsPayableGl =
    coa.find((a) => secRx.test(a.name) && a.account_group === "LIABILITY") ??
    coa.find((a) => /tds\s*payable/i.test(a.name) && a.account_group === "LIABILITY") ??
    coa.find((a) => a.account_group === "LIABILITY") ??
    coa[0];

  const postedVouchers: string[] = [];

  await db.transaction(async (tx) => {
    for (let itemIdx = 0; itemIdx < d.items.length; itemIdx++) {
      const item = d.items[itemIdx];
      await tx.insert(tdsChallans).values({
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        section_code: d.sectionCode,
        pan: item.pan.toUpperCase(),
        deductee_name: item.partyName,
        gross_amount: item.baseAmount.toFixed(2),
        tds_amount: item.tdsAmount.toFixed(2),
        challan_no: d.challanSerialNo,
        bsr_code: d.bsrCode,
        status: "PAID",
      });

      const partyLower = item.partyName.trim().toLowerCase();
      const partyGl =
        coa.find((a) => a.name.trim().toLowerCase() === partyLower) ??
        (partyLower.length >= 4
          ? coa.find((a) => a.is_billwise_on && a.name.toLowerCase().includes(partyLower)) ??
            coa.find((a) => a.name.toLowerCase().includes(partyLower))
          : undefined) ??
        coa.find((a) => a.account_group === "LIABILITY" && /creditor/i.test(a.sub_group || "")) ??
        coa.find((a) => a.account_group === "LIABILITY" && !/tds|gst|tax|duty/i.test(a.name)) ??
        coa[0];

      const tsSuffix = `${Date.now().toString(36).slice(-4).toUpperCase()}${itemIdx + 1}`;
      const vNo = `TDS-${d.sectionCode}-${d.challanSerialNo}-${tsSuffix}`;
      const [v] = await tx
        .insert(vouchers)
        .values({
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          voucher_number: vNo,
          voucher_type: "JOURNAL",
          voucher_sub_type: `TDS_CHALLAN_${d.sectionCode}`,
          posting_date: d.challanDate,
          party_name: item.partyName,
          taxable_amount: item.baseAmount.toFixed(2),
          tds_amount: item.tdsAmount.toFixed(2),
          total_amount: item.tdsAmount.toFixed(2),
          narration: `Auto TDS u/s ${d.sectionCode} @${item.tdsRatePct}% | BSR ${d.bsrCode} | Challan ${d.challanSerialNo} (${d.challanDate}) | Month ${d.month}`,
          status: "POSTED",
          created_by: user.id,
        })
        .returning();

      await tx.insert(journalLines).values([
        {
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          voucher_id: v.id,
          account_id: partyGl.id,
          line_no: 1,
          debit: item.tdsAmount.toFixed(2),
          credit: "0.00",
          is_party_ledger: true,
          description: `TDS u/s ${d.sectionCode} deducted (${item.partyName}) — Challan ${d.challanSerialNo}`,
        },
        {
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          voucher_id: v.id,
          account_id: tdsPayableGl.id,
          line_no: 2,
          debit: "0.00",
          credit: item.tdsAmount.toFixed(2),
          description: `TDS Payable ${d.sectionCode} — BSR ${d.bsrCode} / ${d.challanSerialNo}`,
        },
      ]);
      postedVouchers.push(vNo);
    }
  });

  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    actorUserId: user.id,
    actorEmail: user.email,
    action: "TDS_CHALLAN_CONFIRMED_AUTO_POST",
    resourceType: "TDS_CHALLAN",
    resourceId: `${d.sectionCode}-${d.bsrCode}-${d.challanSerialNo}`,
    summary: `Confirmed ${d.sectionCode} Challan ${d.challanSerialNo} (BSR ${d.bsrCode}, ${d.challanDate}) & posted ${postedVouchers.length} party ledger entries.`,
    after: { month: d.month, sectionCode: d.sectionCode, bsrCode: d.bsrCode, challanSerialNo: d.challanSerialNo, count: postedVouchers.length },
  });

  return NextResponse.json({
    ok: true,
    postedCount: postedVouchers.length,
    postedVouchers,
  });
}
