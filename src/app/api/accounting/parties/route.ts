import { NextResponse, connection } from "next/server";
import { and, asc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { chartOfAccounts, db, entities, journalLines, partyProfiles, vouchers } from "@/db";
import { ensureFeatureLedgers, ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";
import { resolveDidYouMean } from "@/lib/fuzzy-match";
import { resolvePanFromInputs } from "@/lib/gstin-utils";

const createPartySchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid().nullable().optional(),
  partyType: z
    .enum([
      "CUSTOMER",
      "VENDOR",
      "BOTH",
      "LOAN_LENDER",
      "LOAN_BORROWER",
      "FIXED_ASSET",
      "BANK_ACCOUNT",
      "EXPENSE_HEAD",
    ])
    .default("CUSTOMER"),
  name: z.string().min(2).max(160),
  partyCode: z.string().max(160).optional().default(""),
  groupLedgerName: z.string().max(160).optional().default(""),
  pan: z.string().max(16).optional().default(""),
  gstin: z.string().max(20).optional().default(""),
  gstRegistrationType: z
    .enum(["Unregistered", "Regular", "Composition", "Consumer", "Overseas", "SEZ"])
    .optional(),
  countryOfResidence: z.string().max(64).optional().default("India"),
  email: z.string().optional().default(""),
  phone: z.string().optional().default(""),
  address: z.string().max(400).optional().default(""),
  state: z.string().max(80).optional().default(""),
  pincode: z.string().max(12).optional().default(""),
  bankName: z.string().optional().default(""),
  bankAccountNo: z.string().optional().default(""),
  bankIfsc: z.string().optional().default(""),
  creditLimit: z.number().min(0).default(500000),
  paymentTermsDays: z.number().int().min(0).max(3650).default(30),
  creditStatus: z.enum(["ACTIVE", "HOLD", "BLOCKED"]).default("ACTIVE"),
  tdsApplicable: z.boolean().default(false),
  tcsApplicable: z.boolean().default(false),
  msmeEnterpriseType: z.enum(["Unknown", "Micro", "Small", "Medium", "Non-MSME"]).optional().default("Unknown"),
  udyamRegNo: z.string().max(40).optional().default(""),
  msmeActivityType: z.string().max(40).optional().default(""),
  interestRatePct: z.number().min(0).max(60).optional().default(0),
  chargeInterest: z.boolean().optional().default(false),
  loanPrincipal: z.number().min(0).optional().default(0),
  nextDueDate: z.string().max(20).optional().default(""),
  createGlAccount: z.boolean().optional().default(true),
});

const postInterestSchema = z.object({
  action: z.literal("post_interest"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  partyId: z.string().uuid(),
  principal: z.number().positive(),
  daysOverdue: z.number().int().positive().default(30),
  interestMethod: z.enum(["SIMPLE", "COMPOUND_MONTHLY", "COMPOUND_QUARTERLY"]).optional().default("SIMPLE"),
  tdsRatePct: z.number().min(0).max(30).optional().default(0),
  postingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(() => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)),
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId || !UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const branchEntityId = access.permissions.entityId;
  const search = (url.searchParams.get("search") || "").trim();
  const entityIdParam = (url.searchParams.get("entityId") || "").trim();
  const effectiveEntityId =
    branchEntityId || (entityIdParam && entityIdParam !== "ALL" && UUID_RE.test(entityIdParam) ? entityIdParam : "");
  if (search) {
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || "80") || 80));
    const qLower = search.toLowerCase();
    const qLike = `%${qLower}%`;
    const qCompact = qLower.replace(/[^a-z0-9]+/g, "");
    const qCompactLike = qCompact.length >= 2 ? `%${qCompact}%` : qLike;

    const qTokens = qLower
      .split(/[^a-z0-9]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3)
      .slice(0, 4);
    const phoneticCond =
      qTokens.length > 0
        ? sql.join(
            qTokens.map((tok) => {
              const maxDist = tok.length >= 6 ? 2 : 1;
              const tokLike = `%${tok}%`;
              const isAlpha = /[a-z]/.test(tok);
              const wordCond = isAlpha
                ? sql`(_w LIKE ${tokLike} OR (length(_w) >= 3 AND dmetaphone(_w) <> '' AND dmetaphone(_w) = dmetaphone(${tok})) OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`
                : sql`(_w LIKE ${tokLike} OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`;
              return sql`EXISTS (SELECT 1 FROM unnest(regexp_split_to_array(lower(name), '[^a-z0-9]+')) AS _w WHERE length(_w) >= 2 AND ${wordCond})`;
            }),
            sql` OR `
          )
        : null;
    const tokHitScore =
      qTokens.length > 0
        ? sql`(${sql.join(
            qTokens.map((tok) => {
              const maxDist = tok.length >= 6 ? 2 : 1;
              const tokLike = `%${tok}%`;
              const isAlpha = /[a-z]/.test(tok);
              const wordCond = isAlpha
                ? sql`(_w LIKE ${tokLike} OR (length(_w) >= 3 AND dmetaphone(_w) <> '' AND dmetaphone(_w) = dmetaphone(${tok})) OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`
                : sql`(_w LIKE ${tokLike} OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`;
              return sql`(CASE WHEN EXISTS (SELECT 1 FROM unnest(regexp_split_to_array(lower(name), '[^a-z0-9]+')) AS _w WHERE length(_w) >= 2 AND ${wordCond}) THEN 1 ELSE 0 END)`;
            }),
            sql` + `
          )})::float8 / ${qTokens.length}`
        : sql`0`;

    // 1. Elasticsearch-style hybrid: exact + compact + pg_trgm + dmetaphone phonetic + Levenshtein typo-tolerant search
    const fuzzyWhere = (restrictEntity: string) => {
      const entityClause = restrictEntity
        ? sql`AND (entity_id = ${restrictEntity}::uuid OR entity_id IS NULL)`
        : sql``;
      return sql`
        tenant_id = ${tenantId}::uuid
        ${entityClause}
        AND (
          name ILIKE ${qLike}
          OR COALESCE(gstin, '') ILIKE ${qLike}
          OR lower(COALESCE(pan, '')) LIKE ${qLike}
          OR lower(COALESCE(phone, '')) LIKE ${qLike}
          OR lower(COALESCE(state, '')) LIKE ${qLike}
          OR lower(COALESCE(party_code, '')) LIKE ${qLike}
          OR (${qCompact.length >= 2} AND regexp_replace(lower(name), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
          OR (${qCompact.length >= 2} AND regexp_replace(lower(COALESCE(party_code, '')), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
          OR name % ${qLower}
          OR (${qLower.length >= 2} AND word_similarity(${qLower}, lower(name)) >= 0.25)
          ${phoneticCond ? sql`OR (${phoneticCond})` : sql``}
        )
      `;
    };

    const rows = await db
      .select()
      .from(partyProfiles)
      .where(fuzzyWhere(effectiveEntityId))
      .orderBy(
        sql`CASE
          WHEN upper(trim(coalesce(${partyProfiles.gstin}, ''))) = ${qLower.toUpperCase()} AND ${qLower.length >= 5} THEN -1
          WHEN regexp_replace(lower(${partyProfiles.name}), '[^a-z0-9]+', '', 'g') = ${qCompact} THEN 0
          WHEN regexp_replace(lower(${partyProfiles.name}), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike} THEN 1
          WHEN lower(${partyProfiles.name}) LIKE ${qLike} THEN 2
          ELSE 3
        END`,
        sql`GREATEST(${tokHitScore}, similarity(lower(${partyProfiles.name}), ${qLower}), word_similarity(${qLower}, lower(${partyProfiles.name}))) DESC`,
        asc(partyProfiles.name)
      )
      .limit(limit);

    // 2. If user is NOT branch-locked and current entity returned < 15 matches, include sibling-company parties (same tenant only)
    if (!branchEntityId && effectiveEntityId && rows.length < 15) {
      const seenIds = new Set(rows.map((r) => r.id));
      const sibRows = await db
        .select()
        .from(partyProfiles)
        .where(fuzzyWhere(""))
        .orderBy(
          sql`CASE WHEN ${partyProfiles.entity_id} = ${effectiveEntityId}::uuid THEN 0 ELSE 1 END`,
          sql`CASE
            WHEN regexp_replace(lower(${partyProfiles.name}), '[^a-z0-9]+', '', 'g') = ${qCompact} THEN 0
            WHEN regexp_replace(lower(${partyProfiles.name}), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike} THEN 1
            WHEN lower(${partyProfiles.name}) LIKE ${qLike} THEN 2
            ELSE 3
          END`,
          sql`GREATEST(${tokHitScore}, similarity(lower(${partyProfiles.name}), ${qLower}), word_similarity(${qLower}, lower(${partyProfiles.name}))) DESC`,
          asc(partyProfiles.name)
        )
        .limit(limit);
      for (const sr of sibRows) {
        if (!seenIds.has(sr.id) && rows.length < limit) {
          seenIds.add(sr.id);
          rows.push(sr);
        }
      }
    }
    const didYouMean = resolveDidYouMean(search, rows.map((r) => r.name));
    return NextResponse.json({ parties: rows, totalCount: rows.length, didYouMean });
  }
  const allMode = url.searchParams.get("all") === "true";
  const page = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);
  const limit = Math.min(500, Math.max(20, Number(url.searchParams.get("limit") || "200") || 200));
  const listWhere = effectiveEntityId
    ? and(eq(partyProfiles.tenant_id, tenantId), or(eq(partyProfiles.entity_id, effectiveEntityId), isNull(partyProfiles.entity_id)))
    : eq(partyProfiles.tenant_id, tenantId);
  if (allMode) {
    const rows = await db.select().from(partyProfiles).where(listWhere).orderBy(asc(partyProfiles.name));
    return NextResponse.json({ parties: rows, totalCount: rows.length, page: 1, limit: rows.length });
  }
  const rows = await db
    .select()
    .from(partyProfiles)
    .where(listWhere)
    .orderBy(asc(partyProfiles.name))
    .limit(limit)
    .offset((page - 1) * limit);
  return NextResponse.json({ parties: rows, page, limit });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);

  if (body?.action === "post_interest") {
    const parsedInt = postInterestSchema.safeParse(body);
    if (!parsedInt.success) {
      return NextResponse.json({ error: parsedInt.error.flatten() }, { status: 400 });
    }
    const d = parsedInt.data;
    const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
    if (!access || !access.permissions.canPost) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (access.permissions.entityId && access.permissions.entityId !== d.entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

    const [entityRow] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)))
      .limit(1);
    if (!entityRow) return NextResponse.json({ error: "Entity not found in tenant" }, { status: 404 });

    const entFlags = parseEntityFeatures(entityRow.feature_flags, entityRow.is_gst_registered);
    if (entFlags.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(entFlags.booksLockedUntil) && d.postingDate <= entFlags.booksLockedUntil) {
      return NextResponse.json(
        { error: `SAP OB52 Period Lock: Books for ${entityRow.name} are frozen up to ${entFlags.booksLockedUntil}. Unlock in OB52 before posting interest.` },
        { status: 403 }
      );
    }

    const [party] = await db
      .select()
      .from(partyProfiles)
      .where(and(eq(partyProfiles.id, d.partyId), eq(partyProfiles.tenant_id, d.tenantId)))
      .limit(1);
    if (!party) return NextResponse.json({ error: "Party / Loan master not found" }, { status: 404 });
    if (access.permissions.entityId && party.entity_id && party.entity_id !== access.permissions.entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

    const rate = Number(party.interest_rate_pct);
    if (!party.charge_interest || rate <= 0) {
      return NextResponse.json(
        { error: "Overdue/Loan interest is disabled or rate is 0% for this master." },
        { status: 400 }
      );
    }

    const rDec = rate / 100;
    const rawInterest =
      d.interestMethod === "COMPOUND_MONTHLY"
        ? d.principal * (Math.pow(1 + rDec / 12, d.daysOverdue / 30.4375) - 1)
        : d.interestMethod === "COMPOUND_QUARTERLY"
          ? d.principal * (Math.pow(1 + rDec / 4, d.daysOverdue / 91.3125) - 1)
          : (d.principal * rate * d.daysOverdue) / 36500;
    const interestAmount = Number(rawInterest.toFixed(2));
    if (!Number.isFinite(interestAmount) || interestAmount <= 0) {
      return NextResponse.json(
        { error: "Calculated interest rounds to ₹0.00; nothing to post." },
        { status: 400 }
      );
    }
    const tdsDeducted = d.tdsRatePct > 0 ? Number(((interestAmount * d.tdsRatePct) / 100).toFixed(2)) : 0;
    const netInterestPayable = Number((interestAmount - tdsDeducted).toFixed(2));
    const isReceivable = party.party_type === "CUSTOMER" || party.party_type === "LOAN_BORROWER";
    if (!isReceivable && d.tdsRatePct > 0) {
      await ensureFeatureLedgers(d.tenantId, d.entityId, { tds: true });
    }

    const coa = await db
      .select()
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.tenant_id, d.tenantId), eq(chartOfAccounts.entity_id, d.entityId)));

    const pNameLower = party.name.trim().toLowerCase();
    const pCodeLower = (party.party_code || "").trim().toLowerCase();
    const matchedPartyGl = coa.find(
      (a) =>
        (pNameLower.length >= 2 && a.name.trim().toLowerCase().startsWith(pNameLower)) ||
        (pCodeLower.length >= 3 && a.name.trim().toLowerCase().includes(pCodeLower))
    );
    const interestExpenseGl =
      coa.find((a) => /interest/i.test(a.name) && a.account_group === "EXPENSE") ??
      coa.find((a) => a.gl_code === "510100") ??
      coa[0];
    const interestIncomeGl =
      coa.find((a) => /interest/i.test(a.name) && a.account_group === "REVENUE") ??
      coa.find((a) => a.gl_code === "400100") ??
      coa[0];
    const tdsPayableGl =
      coa.find((a) => a.gl_code === "220100") ??
      coa.find((a) => /194a|tds payable/i.test(a.name) && a.account_group === "LIABILITY") ??
      coa.find((a) => a.gl_code === "200100") ??
      coa[0];

    const drAccount = isReceivable
      ? matchedPartyGl ?? coa.find((a) => a.gl_code === "110100") ?? coa[0]
      : interestExpenseGl;
    const crAccount = isReceivable
      ? interestIncomeGl
      : matchedPartyGl ?? coa.find((a) => a.gl_code === "200100") ?? coa[0];
    if (!drAccount || !crAccount) {
      return NextResponse.json({ error: "Chart of Accounts missing required Dr/Cr ledgers for interest posting." }, { status: 400 });
    }
    const creditPartyAmt = !isReceivable && tdsDeducted > 0 && tdsPayableGl ? netInterestPayable : interestAmount;
    const applyTdsLine = !isReceivable && tdsDeducted > 0 && Boolean(tdsPayableGl);
    const totalCrCheck = Number((creditPartyAmt + (applyTdsLine ? tdsDeducted : 0)).toFixed(2));
    if (Math.abs(interestAmount - totalCrCheck) > 0.009) {
      return NextResponse.json({ error: `Interest journal imbalance: Dr ₹${interestAmount} ≠ Cr ₹${totalCrCheck}` }, { status: 400 });
    }

    const voucher = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(vouchers)
        .values({
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          voucher_number: `INT-${Date.now().toString(36).toUpperCase().slice(-6)}-${Math.random().toString(36).slice(2, 5).toUpperCase()}`,
          voucher_type: "JOURNAL",
          voucher_sub_type: "Loan Interest Accrual (Ind AS 23 / 109)",
          posting_date: d.postingDate,
          narration: `Auto ${d.interestMethod} Interest @ ${rate}% p.a. (${d.daysOverdue}d) on Rs ${d.principal} (${party.name})${applyTdsLine ? ` | TDS @ ${d.tdsRatePct}%: Rs ${tdsDeducted}` : ""}`,
          party_name: party.name,
          taxable_amount: interestAmount.toFixed(2),
          tds_amount: (applyTdsLine ? tdsDeducted : 0).toFixed(2),
          total_amount: interestAmount.toFixed(2),
          status: "POSTED",
          created_by: user.id,
        })
        .returning();

      const jLines: Array<typeof journalLines.$inferInsert> = [
        {
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          voucher_id: created.id,
          account_id: drAccount.id,
          line_no: 1,
          debit: interestAmount.toFixed(2),
          credit: "0.00",
          description: isReceivable ? `Interest Receivable — ${party.name}` : `Loan Interest Expense @ ${rate}% p.a. — ${party.name}`,
        },
        {
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          voucher_id: created.id,
          account_id: crAccount.id,
          line_no: 2,
          debit: "0.00",
          credit: creditPartyAmt.toFixed(2),
          description: isReceivable ? `Interest Income @ ${rate}% p.a.` : `Loan Interest Payable — ${party.name}`,
        },
      ];
      if (applyTdsLine && tdsPayableGl) {
        jLines.push({
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          voucher_id: created.id,
          account_id: tdsPayableGl.id,
          line_no: 3,
          debit: "0.00",
          credit: tdsDeducted.toFixed(2),
          description: `TDS u/s 194A Payable @ ${d.tdsRatePct}% (${party.name})`,
        });
      }
      await tx.insert(journalLines).values(jLines);
      return created;
    });

    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      actorUserId: user.id,
      actorEmail: user.email || undefined,
      action: "INTEREST_VOUCHER_POSTED",
      resourceType: "VOUCHER",
      resourceId: voucher.id,
      summary: `Posted ${voucher.voucher_number} interest ₹${interestAmount.toFixed(2)} for ${party.name} (TDS ₹${(applyTdsLine ? tdsDeducted : 0).toFixed(2)})`,
      after: { interestAmount, tdsDeducted: applyTdsLine ? tdsDeducted : 0, partyId: party.id },
    });

    return NextResponse.json({ ok: true, interestAmount, tdsDeducted: applyTdsLine ? tdsDeducted : 0, netInterestPayable, voucher }, { status: 201 });
  }

  const parsed = createPartySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "RBAC: party create permission denied" }, { status: 403 });
  }
  if (access.permissions.entityId && (!d.entityId || access.permissions.entityId !== d.entityId)) {
    return NextResponse.json({ error: "Branch-restricted user must create parties inside their assigned entity." }, { status: 403 });
  }

  const resolvedPartyCode = (d.partyCode.trim() || d.name.trim());
  const existingParties = await db
    .select({
      id: partyProfiles.id,
      entity_id: partyProfiles.entity_id,
      name: partyProfiles.name,
      party_code: partyProfiles.party_code,
      gstin: partyProfiles.gstin,
    })
    .from(partyProfiles)
    .where(eq(partyProfiles.tenant_id, d.tenantId));

  const dupCode = existingParties.find(
    (p) => (p.party_code || p.name).trim().toLowerCase() === resolvedPartyCode.toLowerCase()
  );
  if (dupCode) {
    return NextResponse.json(
      {
        error: `Unique Party / Ledger ID "${resolvedPartyCode}" already exists (${dupCode.name}). Two ledgers can share a display name, but their Unique Ledger ID must be distinct.`,
      },
      { status: 409 }
    );
  }

  const resolvedGstin = d.gstRegistrationType && d.gstRegistrationType !== "Regular" && d.gstRegistrationType !== "Composition" && d.gstRegistrationType !== "SEZ"
    ? ""
    : d.gstin.trim().toUpperCase();
  const allowDupGstin = Boolean((body as Record<string, unknown>)?.allowDuplicateGstin);
  if (resolvedGstin.length === 15 && !allowDupGstin) {
    const dupGstin = existingParties.find(
      (p) =>
        (p.entity_id ?? null) === (d.entityId ?? null) &&
        (p.gstin || "").trim().toUpperCase() === resolvedGstin
    );
    if (dupGstin) {
      return NextResponse.json(
        {
          error: `Party with GSTIN "${resolvedGstin}" already exists as "${dupGstin.name}" (ID: ${dupGstin.party_code || dupGstin.id}). Select the existing party instead of creating a duplicate.`,
          duplicateParty: {
            id: dupGstin.id,
            name: dupGstin.name,
            party_code: dupGstin.party_code,
            gstin: dupGstin.gstin,
          },
        },
        { status: 409 }
      );
    }
  }
  const resolvedPan = resolvePanFromInputs(d.pan, resolvedGstin);
  const resolvedRegType =
    d.gstRegistrationType ??
    (resolvedGstin ? "Regular" : d.countryOfResidence.toLowerCase() !== "india" ? "Overseas" : "Unregistered");

  const [party] = await db
    .insert(partyProfiles)
    .values({
      tenant_id: d.tenantId,
      entity_id: d.entityId ?? null,
      party_type: d.partyType,
      party_code: resolvedPartyCode,
      group_ledger_name: d.groupLedgerName.trim(),
      name: d.name.trim(),
      pan: resolvedPan,
      gstin: resolvedGstin,
      gst_registration_type: resolvedRegType,
      country_of_residence: d.countryOfResidence.trim() || "India",
      email: d.email,
      phone: d.phone,
      address: d.address,
      state: d.state,
      pincode: d.pincode.replace(/\D/g, "").slice(0, 6),
      bank_name: d.bankName,
      bank_account_no: d.bankAccountNo,
      bank_ifsc: d.bankIfsc.toUpperCase(),
      credit_limit: d.creditLimit.toFixed(2),
      payment_terms_days: d.paymentTermsDays,
      credit_status: d.creditStatus,
      tds_applicable: d.tdsApplicable,
      tcs_applicable: d.tcsApplicable,
      msme_enterprise_type: d.msmeEnterpriseType,
      udyam_reg_no: d.udyamRegNo.trim().toUpperCase(),
      msme_activity_type: d.msmeActivityType.trim(),
      interest_rate_pct: d.interestRatePct.toFixed(2),
      charge_interest: d.chargeInterest,
      loan_principal: d.loanPrincipal.toFixed(2),
      next_due_date: d.nextDueDate,
    })
    .returning();

  // Automatically create dedicated sub-ledger GL Master + optional paired Interest / Depreciation Ledger
  let createdGlAccount: typeof chartOfAccounts.$inferSelect | null = null;
  let pairedGlAccount: typeof chartOfAccounts.$inferSelect | null = null;
  if (d.createGlAccount) {
    let targetEntityId = d.entityId;
    if (!targetEntityId) {
      const [firstEnt] = await db
        .select({ id: entities.id })
        .from(entities)
        .where(eq(entities.tenant_id, d.tenantId))
        .limit(1);
      targetEntityId = firstEnt?.id ?? null;
    }
    if (targetEntityId) {
      const groupMap: Record<string, { codePrefix: string; group: string; sub: string }> = {
        CUSTOMER: { codePrefix: "1102", group: "ASSET", sub: "Sundry Debtors" },
        VENDOR: { codePrefix: "2002", group: "LIABILITY", sub: "Sundry Creditors" },
        BOTH: { codePrefix: "1102", group: "ASSET", sub: "Sundry Debtors / Creditors" },
        LOAN_LENDER: { codePrefix: "2301", group: "LIABILITY", sub: "Secured & Unsecured Loans" },
        LOAN_BORROWER: { codePrefix: "1401", group: "ASSET", sub: "Loans & Advances Given" },
        FIXED_ASSET: { codePrefix: "1501", group: "ASSET", sub: "Fixed Assets & PPE" },
        BANK_ACCOUNT: { codePrefix: "1002", group: "ASSET", sub: "Bank Accounts" },
        EXPENSE_HEAD: { codePrefix: "5102", group: "EXPENSE", sub: "Indirect Expenses" },
      };
      const meta = groupMap[d.partyType];
      if (meta) {
        const isBank = d.partyType === "BANK_ACCOUNT";
        const isLoanAsset = d.partyType === "LOAN_BORROWER";
        const isLoanLiab = d.partyType === "LOAN_LENDER";
        const isFixedAsset = d.partyType === "FIXED_ASSET";
        const suffix = Date.now().toString().slice(-3);
        const [insertedGl] = await db
          .insert(chartOfAccounts)
          .values({
            tenant_id: d.tenantId,
            entity_id: targetEntityId,
            gl_code: `${meta.codePrefix}${suffix}`,
            name: `${d.name.trim()}${d.interestRatePct > 0 ? ` (${d.interestRatePct}% Int.)` : ""}${isBank && d.bankAccountNo ? ` [A/c ..${d.bankAccountNo.slice(-4)}]` : ""}`,
            account_group: meta.group,
            sub_group: meta.sub,
            opening_balance: d.loanPrincipal > 0 ? d.loanPrincipal.toFixed(2) : "0",
            opening_balance_type: isBank || isLoanAsset ? "DR" : isLoanLiab ? "CR" : "DR",
            is_bank_account: isBank,
            bank_name: isBank ? d.bankName : "",
            bank_account_no: isBank ? d.bankAccountNo : "",
            bank_ifsc: isBank ? d.bankIfsc.toUpperCase() : "",
          })
          .returning();
        createdGlAccount = insertedGl ?? null;

        // Auto-create paired default Interest Ledger (for Loans) or Depreciation Ledger (for Fixed Assets)
        if (isLoanLiab || isLoanAsset) {
          const [paired] = await db
            .insert(chartOfAccounts)
            .values({
              tenant_id: d.tenantId,
              entity_id: targetEntityId,
              gl_code: `${isLoanLiab ? "5201" : "4201"}${suffix}`,
              name: isLoanLiab ? `Interest Paid — ${d.name}` : `Interest Received — ${d.name}`,
              account_group: isLoanLiab ? "EXPENSE" : "REVENUE",
              sub_group: isLoanLiab ? "Finance Costs / Interest" : "Indirect Incomes / Interest",
              opening_balance: "0",
              opening_balance_type: isLoanLiab ? "DR" : "CR",
              is_bank_account: false,
            })
            .returning();
          pairedGlAccount = paired ?? null;
        } else if (isFixedAsset) {
          const [paired] = await db
            .insert(chartOfAccounts)
            .values({
              tenant_id: d.tenantId,
              entity_id: targetEntityId,
              gl_code: `5301${suffix}`,
              name: `Depreciation — ${d.name}`,
              account_group: "EXPENSE",
              sub_group: "Depreciation & Amortisation",
              opening_balance: "0",
              opening_balance_type: "DR",
              is_bank_account: false,
            })
            .returning();
          pairedGlAccount = paired ?? null;
        }
      }
    }
  }

  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    actorUserId: user.id,
    actorEmail: user.email,
    action: "CREATE_PARTY_MASTER",
    resourceType: "PARTY_PROFILE",
    resourceId: party.id,
    summary: `Created ${d.partyType} master "${party.name}"${pairedGlAccount ? ` + paired ledger "${pairedGlAccount.name}"` : ""}`,
    after: {
      name: party.name,
      partyType: party.party_type,
      interestRatePct: party.interest_rate_pct,
      loanPrincipal: party.loan_principal,
      pairedLedger: pairedGlAccount?.name ?? null,
    },
  });

  return NextResponse.json({ ok: true, party, glAccount: createdGlAccount, pairedLedger: pairedGlAccount }, { status: 201 });
}

const updatePartySchema = createPartySchema.partial().extend({
  tenantId: z.string().uuid(),
  partyId: z.string().uuid(),
});

export async function PATCH(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = updatePartySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "RBAC: party update permission denied" }, { status: 403 });
  }

  const [existingParty] = await db
    .select()
    .from(partyProfiles)
    .where(and(eq(partyProfiles.id, d.partyId), eq(partyProfiles.tenant_id, d.tenantId)))
    .limit(1);
  if (!existingParty) return NextResponse.json({ error: "Party not found" }, { status: 404 });
  if (access.permissions.entityId && existingParty.entity_id !== access.permissions.entityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }

  const updates: Partial<typeof partyProfiles.$inferInsert> = {};
  if (d.partyType !== undefined) updates.party_type = d.partyType;
  if (d.name !== undefined) updates.name = d.name.trim();
  if (d.partyCode !== undefined && d.partyCode.trim()) {
    const nextCode = d.partyCode.trim();
    const existingParties = await db
      .select({ id: partyProfiles.id, name: partyProfiles.name, party_code: partyProfiles.party_code })
      .from(partyProfiles)
      .where(eq(partyProfiles.tenant_id, d.tenantId));
    const dupCode = existingParties.find(
      (p) => p.id !== d.partyId && (p.party_code || p.name).trim().toLowerCase() === nextCode.toLowerCase()
    );
    if (dupCode) {
      return NextResponse.json(
        { error: `Unique Party / Ledger ID "${nextCode}" is already used by "${dupCode.name}".` },
        { status: 409 }
      );
    }
    updates.party_code = nextCode;
  }
  if (d.groupLedgerName !== undefined) updates.group_ledger_name = d.groupLedgerName.trim();
  if (d.gstin !== undefined) {
    const nextGstin = d.gstin.trim().toUpperCase();
    const allowDupGstin = Boolean((body as Record<string, unknown>)?.allowDuplicateGstin);
    if (nextGstin.length === 15 && !allowDupGstin) {
      const sameEntParties = await db
        .select({
          id: partyProfiles.id,
          entity_id: partyProfiles.entity_id,
          name: partyProfiles.name,
          party_code: partyProfiles.party_code,
          gstin: partyProfiles.gstin,
        })
        .from(partyProfiles)
        .where(eq(partyProfiles.tenant_id, d.tenantId));
      const dupGstin = sameEntParties.find(
        (p) =>
          p.id !== d.partyId &&
          (p.entity_id ?? null) === (existingParty.entity_id ?? null) &&
          (p.gstin || "").trim().toUpperCase() === nextGstin
      );
      if (dupGstin) {
        return NextResponse.json(
          {
            error: `GSTIN "${nextGstin}" is already assigned to "${dupGstin.name}" (ID: ${dupGstin.party_code || dupGstin.id}).`,
            duplicateParty: {
              id: dupGstin.id,
              name: dupGstin.name,
              party_code: dupGstin.party_code,
              gstin: dupGstin.gstin,
            },
          },
          { status: 409 }
        );
      }
    }
    updates.gstin = nextGstin;
  }
  if (d.pan !== undefined || d.gstin !== undefined) {
    const resolved = resolvePanFromInputs(d.pan, d.gstin);
    if (resolved || d.pan !== undefined) updates.pan = resolved;
  }
  if (d.gstRegistrationType !== undefined) {
    updates.gst_registration_type = d.gstRegistrationType;
    if (!["Regular", "Composition", "SEZ"].includes(d.gstRegistrationType)) {
      updates.gstin = "";
    }
  }
  if (d.countryOfResidence !== undefined) updates.country_of_residence = d.countryOfResidence.trim() || "India";
  if (d.email !== undefined) updates.email = d.email.trim();
  if (d.phone !== undefined) updates.phone = d.phone.trim();
  if (d.address !== undefined) updates.address = d.address.trim();
  if (d.state !== undefined) updates.state = d.state.trim();
  if (d.pincode !== undefined) updates.pincode = d.pincode.replace(/\D/g, "").slice(0, 6);
  if (d.bankName !== undefined) updates.bank_name = d.bankName.trim();
  if (d.bankAccountNo !== undefined) updates.bank_account_no = d.bankAccountNo.trim();
  if (d.bankIfsc !== undefined) updates.bank_ifsc = d.bankIfsc.trim().toUpperCase();
  if (d.creditLimit !== undefined) updates.credit_limit = d.creditLimit.toFixed(2);
  if (d.paymentTermsDays !== undefined) updates.payment_terms_days = d.paymentTermsDays;
  if (d.creditStatus !== undefined) updates.credit_status = d.creditStatus;
  if (d.tdsApplicable !== undefined) updates.tds_applicable = d.tdsApplicable;
  if (d.tcsApplicable !== undefined) updates.tcs_applicable = d.tcsApplicable;
  if (d.msmeEnterpriseType !== undefined) updates.msme_enterprise_type = d.msmeEnterpriseType;
  if (d.udyamRegNo !== undefined) updates.udyam_reg_no = d.udyamRegNo.trim().toUpperCase();
  if (d.msmeActivityType !== undefined) updates.msme_activity_type = d.msmeActivityType.trim();
  if (d.interestRatePct !== undefined) updates.interest_rate_pct = d.interestRatePct.toFixed(2);
  if (d.chargeInterest !== undefined) updates.charge_interest = d.chargeInterest;
  if (d.loanPrincipal !== undefined) updates.loan_principal = d.loanPrincipal.toFixed(2);
  if (d.nextDueDate !== undefined) updates.next_due_date = d.nextDueDate.trim();

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ ok: true, party: existingParty });
  }

  const [party] = await db
    .update(partyProfiles)
    .set(updates)
    .where(and(eq(partyProfiles.id, d.partyId), eq(partyProfiles.tenant_id, d.tenantId)))
    .returning();

  if (!party) return NextResponse.json({ error: "Party not found" }, { status: 404 });
  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    actorUserId: user.id,
    actorEmail: user.email,
    action: "UPDATE_PARTY_MASTER",
    resourceType: "PARTY_PROFILE",
    resourceId: party.id,
    summary: `Updated master "${party.name}"`,
    before: {
      name: existingParty.name,
      party_type: existingParty.party_type,
      gstin: existingParty.gstin,
      gst_registration_type: existingParty.gst_registration_type,
      pan: existingParty.pan,
      address: existingParty.address,
      state: existingParty.state,
      pincode: existingParty.pincode,
      email: existingParty.email,
      phone: existingParty.phone,
      bank_name: existingParty.bank_name,
      bank_account_no: existingParty.bank_account_no,
      bank_ifsc: existingParty.bank_ifsc,
      credit_status: existingParty.credit_status,
      credit_limit: existingParty.credit_limit,
      payment_terms_days: existingParty.payment_terms_days,
    },
    after: updates as Record<string, unknown>,
  });
  return NextResponse.json({ ok: true, party });
}
