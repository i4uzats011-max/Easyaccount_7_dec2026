import { NextResponse, connection } from "next/server";
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import {
  chartOfAccounts,
  db,
  entities,
  gstPortalRecords,
  journalLines,
  partyProfiles,
  vouchers,
} from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";
import {
  buildGstReconReport,
  buildGstr9And9cArchitecture,
  normalizeInvKey,
  toMmYyyy,
  type GstReturnKind,
} from "@/lib/gst-recon";
import { parseGstDateToIso } from "@/lib/gst-reg-date";
import {
  resolveEntityGstRegistrationDate,
  saveEntityGstRegistrationDate,
} from "@/lib/gst-reg-date-server";
import { isExplicitInputCreditGstLedger, isOutputGstLedger } from "@/lib/tax-ledger-selector";

interface PortalInvoiceRow {
  section: string;
  ctin: string;
  partyName: string;
  inum: string;
  idt: string;
  pos: string;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
  csamt: number;
  val: number;
  boeNo: string;
  portCode: string;
  imsAction: "ACCEPT" | "REJECT" | "PENDING";
}

function extractPortalRowsFromPayload(raw: unknown): PortalInvoiceRow[] {
  const out: PortalInvoiceRow[] = [];
  if (!raw || typeof raw !== "object") return out;

  const pushInv = (section: string, ctin: string, partyName: string, inv: Record<string, unknown>) => {
    const boeObj = inv.boe && typeof inv.boe === "object" ? (inv.boe as Record<string, unknown>) : undefined;
    const isImpSec = section === "IMPG" || section === "IMPGSEZ";
    const boeNoRaw = String(
      inv.boenum || inv.benum || inv.boe_no || inv.docnum || boeObj?.boenum || boeObj?.benum || boeObj?.docnum || ""
    ).trim();
    const inum = String(
      inv.inum || inv.nt_num || inv.ntnum || boeNoRaw || inv.invoiceNumber || ""
    ).trim();
    if (!inum) return;
    const items = Array.isArray(inv.itms) ? (inv.itms as Array<Record<string, unknown>>) : [];
    let txval = Number(inv.txval ?? inv.taxable_value ?? boeObj?.txval ?? 0);
    let iamt = Number(inv.iamt ?? inv.igst ?? boeObj?.iamt ?? boeObj?.igst ?? 0);
    let camt = Number(inv.camt ?? inv.cgst ?? 0);
    let samt = Number(inv.samt ?? inv.sgst ?? 0);
    let csamt = Number(inv.csamt ?? inv.cess ?? boeObj?.csamt ?? boeObj?.cess ?? 0);

    if (items.length > 0 && txval === 0) {
      for (const it of items) {
        const det = (it.itm_det as Record<string, unknown> | undefined) || it;
        txval += Number(det.txval ?? 0);
        iamt += Number(det.iamt ?? det.igst ?? 0);
        camt += Number(det.camt ?? det.cgst ?? 0);
        samt += Number(det.samt ?? det.sgst ?? 0);
        csamt += Number(det.csamt ?? det.cess ?? 0);
      }
    }

    const computedInvTotal = Number((txval + iamt + camt + samt + csamt).toFixed(2));
    const rawVal = Number(inv.val ?? boeObj?.val ?? 0);
    // For Import Purchase (IMPG / IMPGSEZ) or when portal omits/zeroes val: Invoice Total = Taxable + GST
    let val = isImpSec || !Number.isFinite(rawVal) || rawVal === 0 ? computedInvTotal : rawVal;
    // GSTR-1/2A/2B Credit Notes (ntty/typ = "C") carry positive JSON values but reduce outward tax / inward ITC.
    // Storing them negative keeps GSTR-2B Table 8A, section sums, varianceTax, and IMS auto-book guards exact.
    if (section === "CDNR" || section === "CDNUR") {
      const noteType = String(inv.ntty || inv.typ || "").trim().toUpperCase();
      if (noteType === "C" || noteType === "CREDIT") {
        txval = -Math.abs(txval);
        iamt = -Math.abs(iamt);
        camt = -Math.abs(camt);
        samt = -Math.abs(samt);
        csamt = -Math.abs(csamt);
        val = -Math.abs(val);
      }
    }
    out.push({
      section,
      ctin: (ctin || String(inv.ctin || "")).toUpperCase(),
      partyName: partyName || String(inv.trdnm || inv.partyName || (isImpSec ? "Customs Import" : "")),
      inum,
      idt: String(inv.idt || inv.nt_dt || inv.boedt || inv.bedt || inv.refdt || inv.recvdt || inv.docdt || boeObj?.boedt || boeObj?.bedt || boeObj?.refdt || ""),
      pos: String(inv.pos || ""),
      txval: Number(txval.toFixed(2)),
      iamt: Number(iamt.toFixed(2)),
      camt: Number(camt.toFixed(2)),
      samt: Number(samt.toFixed(2)),
      csamt: Number(csamt.toFixed(2)),
      val: Number(val.toFixed(2)),
      boeNo: boeNoRaw || (isImpSec ? inum : ""),
      portCode: String(inv.portcd || inv.portcode || inv.portCode || inv.port_code || inv.prtcd || boeObj?.portcd || boeObj?.portcode || boeObj?.port_code || ""),
      imsAction: "PENDING",
    });
  };

  if (Array.isArray(raw)) {
    for (const row of raw) {
      if (row && typeof row === "object") {
        const r = row as Record<string, unknown>;
        pushInv(String(r.section || "B2B"), String(r.ctin || ""), String(r.partyName || ""), r);
      }
    }
    return out;
  }

  const obj = raw as Record<string, unknown>;
  const dataRoot = (obj.data as Record<string, unknown> | undefined) || obj;
  const docdata = (dataRoot.docdata as Record<string, unknown> | undefined) || dataRoot;

  for (const secKey of ["b2b", "b2ba", "cdnr", "cdn", "cdnra"] as const) {
    const groups = docdata[secKey];
    if (!Array.isArray(groups)) continue;
    const normSec = secKey.startsWith("cdn") ? "CDNR" : "B2B";
    for (const g of groups as Array<Record<string, unknown>>) {
      const ctin = String(g.ctin || "");
      const partyName = String(g.trdnm || g.cname || "");
      const list = (g.inv || g.nt || []) as Array<Record<string, unknown>>;
      if (Array.isArray(list)) {
        for (const inv of list) pushInv(normSec, ctin, partyName, inv);
      }
    }
  }

  for (const impKey of ["impg", "impgsez"] as const) {
    const arr = docdata[impKey];
    if (!Array.isArray(arr)) continue;
    const sec = impKey.toUpperCase();
    for (const inv of arr as Array<Record<string, unknown>>) {
      const nestedList = Array.isArray(inv.boe)
        ? (inv.boe as Array<Record<string, unknown>>)
        : Array.isArray(inv.impg)
          ? (inv.impg as Array<Record<string, unknown>>)
          : Array.isArray(inv.inv)
            ? (inv.inv as Array<Record<string, unknown>>)
            : null;
      if (nestedList && nestedList.length > 0) {
        const ctin = String(inv.ctin || "");
        const trdnm = String(inv.trdnm || inv.cname || "Customs Import");
        for (const sub of nestedList) pushInv(sec, ctin, trdnm, sub);
      } else {
        pushInv(sec, String(inv.ctin || ""), String(inv.trdnm || inv.cname || "Customs Import"), inv);
      }
    }
  }

  return out;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function expandIsoMonthsMmYyyy(fromIso: string, toIso: string, maxMonths = 120): string[] {
  const fm = fromIso.match(/^(\d{4})-(\d{2})-\d{2}$/);
  const tm = toIso.match(/^(\d{4})-(\d{2})-\d{2}$/);
  if (!fm || !tm) return [];
  const a = Number(fm[1]) * 12 + (Number(fm[2]) - 1);
  const b = Number(tm[1]) * 12 + (Number(tm[2]) - 1);
  const start = Math.min(a, b);
  const end = Math.min(Math.max(a, b), start + maxMonths - 1);
  const out: string[] = [];
  for (let i = start; i <= end; i += 1) {
    out.push(`${String((i % 12) + 1).padStart(2, "0")}${Math.floor(i / 12)}`);
  }
  return out;
}

function mmYyyyToBounds(p: string): { from: string; to: string } | null {
  if (!/^(0[1-9]|1[0-2])\d{4}$/.test(p)) return null;
  const mm = Number(p.slice(0, 2));
  const yy = Number(p.slice(2, 6));
  const lastDay = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return {
    from: `${yy}-${String(mm).padStart(2, "0")}-01`,
    to: `${yy}-${String(mm).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
  };
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const entityId = url.searchParams.get("entityId");
  const returnType = (url.searchParams.get("returnType") || "GSTR2B").toUpperCase() as GstReturnKind;
  const rawFrom = url.searchParams.get("from") || "";
  const rawTo = url.searchParams.get("to") || "";
  const periodLabel = url.searchParams.get("period") || "";
  const allPeriods = url.searchParams.get("allPeriods") === "1" || url.searchParams.get("allPeriods") === "true";

  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && entityId && entityId !== "ALL" && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }
  const scopedEntityId = access.permissions.entityId || (entityId && entityId !== "ALL" ? entityId : null);

  await ensureErpSchemaReady();

  const hasValidFrom = /^\d{4}-\d{2}-\d{2}$/.test(rawFrom);
  const hasValidTo = /^\d{4}-\d{2}-\d{2}$/.test(rawTo);
  const hasValidPeriod = /^(0[1-9]|1[0-2])\d{4}$/.test(periodLabel);
  const periodBounds = hasValidPeriod ? mmYyyyToBounds(periodLabel) : null;
  const from = allPeriods ? "" : hasValidFrom ? rawFrom : periodBounds?.from || "";
  const to = allPeriods ? "" : hasValidTo ? rawTo : periodBounds?.to || "";

  const vConds = [eq(vouchers.tenant_id, tenantId)];
  if (scopedEntityId) vConds.push(eq(vouchers.entity_id, scopedEntityId));
  if (from) vConds.push(gte(vouchers.posting_date, from));
  if (to) vConds.push(lte(vouchers.posting_date, to));

  const pConds = [eq(gstPortalRecords.tenant_id, tenantId)];
  if (scopedEntityId) pConds.push(eq(gstPortalRecords.entity_id, scopedEntityId));
  if (!allPeriods) {
    if (hasValidPeriod) {
      pConds.push(eq(gstPortalRecords.ret_period, periodLabel));
    } else if (from && to) {
      const rangeMonths = expandIsoMonthsMmYyyy(from, to, 120);
      if (rangeMonths.length > 0) pConds.push(inArray(gstPortalRecords.ret_period, rangeMonths));
    }
  }

  const eConds = [eq(entities.tenant_id, tenantId)];
  if (scopedEntityId) eConds.push(eq(entities.id, scopedEntityId));

  const [vRows, portalRows, parties, entityRows, dnDirRes, glTaxRes, availVchRes, availPortalRes] = await Promise.all([
    db.select().from(vouchers).where(and(...vConds)).orderBy(desc(vouchers.posting_date)),
    db.select().from(gstPortalRecords).where(and(...pConds)),
    db
      .select()
      .from(partyProfiles)
      .where(
        scopedEntityId
          ? and(
              eq(partyProfiles.tenant_id, tenantId),
              or(eq(partyProfiles.entity_id, scopedEntityId), isNull(partyProfiles.entity_id))
            )
          : eq(partyProfiles.tenant_id, tenantId)
      ),
    db.select().from(entities).where(and(...eConds)),
    db
      .execute(sql`
        SELECT v.id,
          CASE
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'REVENUE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'OUTWARD'
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'EXPENSE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'INWARD'
            ELSE 'OTHER'
          END AS dir
        FROM vouchers v
        INNER JOIN journal_lines jl ON jl.voucher_id = v.id
        INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND v.voucher_type = 'DEBIT_NOTE'
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
        GROUP BY v.id
      `)
      .catch(() => ({ rows: [] })),
    db
      .execute(sql`
        SELECT v.id,
          COALESCE(SUM(CASE WHEN coa.name ~* '\\migst\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|igst\\s*\\d)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS igst,
          COALESCE(SUM(CASE WHEN coa.name ~* '\\mcgst\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|cgst\\s*\\d)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS cgst,
          COALESCE(SUM(CASE WHEN coa.name ~* '\\m(sgst|utgst)\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|sgst\\s*\\d|utgst\\s*\\d)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS sgst,
          COALESCE(SUM(CASE WHEN coa.name ~* '\\mcess\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|cess)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS cess,
          COALESCE(SUM(CASE WHEN (coa.account_group IN ('EXPENSE','REVENUE') OR coa.sub_group ~* '(fixed asset|purchase|sales)') AND coa.name !~* 'round\\s*off' AND coa.name !~* '\\m(igst|cgst|sgst|utgst|cess)\\M' THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0)::text AS base_amt
        FROM vouchers v
        INNER JOIN journal_lines jl ON jl.voucher_id = v.id
        INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND COALESCE(v.gst_amount, 0) = 0
          AND v.is_import = false
          AND v.voucher_type IN ('SALES','PURCHASE','CREDIT_NOTE','DEBIT_NOTE','EXPENSE','JOURNAL')
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
          ${from ? sql`AND v.posting_date >= ${from}` : sql``}
          ${to ? sql`AND v.posting_date <= ${to}` : sql``}
        GROUP BY v.id
        HAVING COALESCE(SUM(CASE WHEN coa.name ~* '\\m(igst|cgst|sgst|utgst|cess)\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* '(input|output|\\m(igst|cgst|sgst|utgst)\\s*\\d)') THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0) > 0
          AND (
            MIN(v.voucher_type) <> 'JOURNAL'
            OR (
              COALESCE(MIN(v.party_gstin), '') <> ''
              AND COALESCE(SUM(CASE WHEN coa.name ~* '\\m(igst|cgst|sgst|utgst|cess)\\M' AND (coa.sub_group ~* '(duties|tax|gst)' OR coa.name ~* 'input') THEN jl.debit ELSE 0 END), 0) > 0
              AND COALESCE(SUM(CASE WHEN (coa.account_group IN ('EXPENSE','REVENUE') OR coa.sub_group ~* '(fixed asset|purchase|sales)') AND coa.name !~* 'round\\s*off' AND coa.name !~* '\\m(igst|cgst|sgst|utgst|cess)\\M' THEN GREATEST(jl.debit, jl.credit) ELSE 0 END), 0) > 0
            )
          )
      `)
      .catch(() => ({ rows: [] })),
    db
      .execute(sql`
        SELECT DISTINCT SUBSTRING(v.posting_date, 6, 2) || SUBSTRING(v.posting_date, 1, 4) AS p
        FROM vouchers v
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND LENGTH(v.posting_date) >= 7
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
      `)
      .catch(() => ({ rows: [] })),
    db
      .execute(sql`
        SELECT DISTINCT gp.ret_period AS p
        FROM gst_portal_records gp
        WHERE gp.tenant_id = ${tenantId}::uuid
          AND LENGTH(gp.ret_period) = 6
          ${scopedEntityId ? sql`AND gp.entity_id = ${scopedEntityId}::uuid` : sql``}
      `)
      .catch(() => ({ rows: [] })),
  ]);

  const dnDirMap = new Map<string, "OUTWARD" | "INWARD" | "OTHER">();
  for (const r of (dnDirRes.rows ?? []) as Array<{ id: string; dir: string }>) {
    const dir = r.dir === "OUTWARD" || r.dir === "INWARD" ? r.dir : "OTHER";
    dnDirMap.set(String(r.id), dir);
  }

  const glTaxSplits = new Map<string, { taxable: number; igst: number; cgst: number; sgst: number; cess: number; taxTotal: number }>();
  for (const r of (glTaxRes.rows ?? []) as Array<{ id: string; igst: string; cgst: string; sgst: string; cess: string; base_amt: string }>) {
    const igst = Number(Number(r.igst || 0).toFixed(2));
    const cgst = Number(Number(r.cgst || 0).toFixed(2));
    const sgst = Number(Number(r.sgst || 0).toFixed(2));
    const cess = Number(Number(r.cess || 0).toFixed(2));
    const taxTotal = Number((igst + cgst + sgst + cess).toFixed(2));
    if (taxTotal > 0) {
      glTaxSplits.set(String(r.id), {
        taxable: Number(Number(r.base_amt || 0).toFixed(2)),
        igst,
        cgst,
        sgst,
        cess,
        taxTotal,
      });
    }
  }

  const availPeriodSet = new Set<string>();
  for (const r of (availVchRes.rows ?? []) as Array<{ p?: string }>) {
    if (r.p && /^(0[1-9]|1[0-2])\d{4}$/.test(r.p)) availPeriodSet.add(r.p);
  }
  for (const r of (availPortalRes.rows ?? []) as Array<{ p?: string }>) {
    if (r.p && /^(0[1-9]|1[0-2])\d{4}$/.test(r.p)) availPeriodSet.add(r.p);
  }
  const availablePeriods = Array.from(availPeriodSet).sort((a, b) => {
    const ka = Number(a.slice(2, 6)) * 12 + Number(a.slice(0, 2));
    const kb = Number(b.slice(2, 6)) * 12 + Number(b.slice(0, 2));
    return ka - kb;
  });

  const ownGstin = entityRows[0]?.gstin ?? null;
  const primaryEnt = scopedEntityId ? entityRows[0] : null;
  let entityFlagsObj: Record<string, unknown> | null = null;
  if (primaryEnt?.feature_flags) {
    try {
      const p = JSON.parse(primaryEnt.feature_flags);
      if (p && typeof p === "object") entityFlagsObj = p as Record<string, unknown>;
    } catch {
      entityFlagsObj = null;
    }
  }
  const { regDateIso: gstRegistrationDate, source: gstRegistrationDateSource } =
    primaryEnt && ownGstin && /^[0-9A-Z]{15}$/i.test(ownGstin.trim())
      ? await resolveEntityGstRegistrationDate({
          entityId: primaryEnt.id,
          gstin: ownGstin,
          existingFlags: entityFlagsObj,
          allowLookup: Boolean(process.env.GSTIN_API_KEY),
        })
      : { regDateIso: "", source: "NONE" as const };

  const report = buildGstReconReport({
    returnType,
    periodLabel: allPeriods ? "All Periods" : periodLabel || (from && to ? `${from} to ${to}` : "All Periods"),
    ownGstin,
    vouchers: vRows,
    portalRecords: portalRows,
    partyProfiles: parties,
    debitNoteDirections: dnDirMap,
    glTaxSplits,
  });

  const gstr9And9c = buildGstr9And9cArchitecture({
    vouchers: vRows,
    portalRecords: portalRows,
    debitNoteDirections: dnDirMap,
  });

  return NextResponse.json({
    ok: true,
    report,
    gstr9And9c,
    portalRecordsCount: portalRows.length,
    availablePeriods,
    appliedScope: allPeriods ? "ALL_PERIODS" : hasValidPeriod ? periodLabel : "DATE_RANGE",
    gstRegistrationDate,
    gstRegistrationDateSource,
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await ensureErpSchemaReady();

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const tenantId = typeof body?.tenantId === "string" ? body.tenantId : "";
  const entityId = typeof body?.entityId === "string" ? body.entityId : "";
  if (!tenantId || !UUID_RE.test(tenantId) || !entityId || !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid tenantId and entityId UUIDs required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  if (body?.action === "import_portal_json") {
    const allowedReturnTypes = new Set(["GSTR2B", "GSTR2A", "GSTR1", "GSTR1A", "IMS"]);
    const rawRetType = String(body.returnType || "GSTR2B").toUpperCase();
    const returnType = allowedReturnTypes.has(rawRetType) ? rawRetType : "GSTR2B";
    const rawRetPeriod = String(body.retPeriod || "").trim();
    if (rawRetPeriod && !/^(0[1-9]|1[0-2])\d{4}$/.test(rawRetPeriod)) {
      return NextResponse.json({ error: "retPeriod must be MMYYYY format (e.g. 042026)." }, { status: 400 });
    }
    const retPeriod =
      rawRetPeriod || toMmYyyy(new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10));
    let rawJsonPayload = body.portalJson;
    if (typeof rawJsonPayload === "string") {
      if (rawJsonPayload.length > 10 * 1024 * 1024) {
        return NextResponse.json({ error: "Portal JSON payload exceeds 10 MB limit." }, { status: 413 });
      }
      try {
        rawJsonPayload = JSON.parse(rawJsonPayload);
      } catch {
        return NextResponse.json({ error: "Invalid portal JSON format." }, { status: 400 });
      }
    }
    const extracted = extractPortalRowsFromPayload(rawJsonPayload).slice(0, 5000);
    if (extracted.length === 0) {
      return NextResponse.json(
        { error: "No B2B/CDNR/IMPG invoice rows found in portal JSON payload." },
        { status: 400 }
      );
    }

    const bookVouchers = await db
      .select()
      .from(vouchers)
      .where(and(eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId), eq(vouchers.status, "POSTED")));

    let inserted = 0;
    let matchedCount = 0;
    await db.transaction(async (tx) => {
      // Replace cached portal rows for this (entity, returnType, retPeriod)
      await tx
        .delete(gstPortalRecords)
        .where(
          and(
            eq(gstPortalRecords.tenant_id, tenantId),
            eq(gstPortalRecords.entity_id, entityId),
            eq(gstPortalRecords.return_type, returnType),
            eq(gstPortalRecords.ret_period, retPeriod)
          )
        );

      for (const row of extracted) {
        const match = bookVouchers.find((v) => {
          if ((row.section === "IMPG" || row.section === "IMPGSEZ") && (row.boeNo || row.inum)) {
            return normalizeInvKey(v.bill_of_entry_no) === normalizeInvKey(row.boeNo || row.inum);
          }
          if (!row.ctin || row.ctin.trim().length < 15) return false;
          const ctinMatch = (v.party_gstin || "").trim().toUpperCase() === row.ctin.trim().toUpperCase();
          const numMatch =
            normalizeInvKey(v.supplier_invoice_no || v.voucher_number) === normalizeInvKey(row.inum);
          return ctinMatch && numMatch;
        });

        let reconStatus = "PORTAL_ONLY";
        if (match) {
          matchedCount++;
          const isImpRow = row.section === "IMPG" || row.section === "IMPGSEZ" || Boolean(match.is_import || match.bill_of_entry_no);
          const matchTaxable = isImpRow && Number(match.assessable_value || 0) > 0
            ? Number(match.assessable_value)
            : Number(match.taxable_amount || 0);
          const diffTaxable = Math.abs(Math.abs(matchTaxable) - Math.abs(row.txval));
          const diffTax = Math.abs(
            Math.abs(Number(match.gst_amount || 0)) - Math.abs(row.iamt + row.camt + row.samt + row.csamt)
          );
          const vPeriod = toMmYyyy(match.posting_date);
          reconStatus =
            vPeriod !== retPeriod
              ? "PERIOD_MISMATCH"
              : diffTaxable <= 1 && diffTax <= 1
                ? "RECONCILED"
                : "MISMATCHED";

          await tx
            .update(vouchers)
            .set({ gst_recon_status: reconStatus, gst_portal_period: retPeriod })
            .where(and(eq(vouchers.id, match.id), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)));
        }

        await tx.insert(gstPortalRecords).values({
          tenant_id: tenantId,
          entity_id: entityId,
          return_type: returnType,
          ret_period: retPeriod,
          section: row.section,
          ctin: row.ctin,
          party_name: row.partyName,
          inum: row.inum,
          idt: row.idt,
          pos: row.pos,
          txval: row.txval.toFixed(2),
          iamt: row.iamt.toFixed(2),
          camt: row.camt.toFixed(2),
          samt: row.samt.toFixed(2),
          csamt: row.csamt.toFixed(2),
          val: row.val.toFixed(2),
          boe_no: row.boeNo,
          port_code: row.portCode,
          matched_voucher_id: match?.id ?? null,
          recon_status: reconStatus,
          ims_action: row.imsAction,
          raw_json: JSON.stringify(row),
        });
        inserted++;
      }
    });

    return NextResponse.json({
      ok: true,
      insertedCount: inserted,
      matchedCount,
      portalOnlyCount: inserted - matchedCount,
    });
  }

  if (body?.action === "resolve_uncertain") {
    const voucherId = String(body.voucherId || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(voucherId)) {
      return NextResponse.json({ error: "Valid voucherId UUID required" }, { status: 400 });
    }

    const [targetVch] = await db
      .select({ id: vouchers.id, posting_date: vouchers.posting_date })
      .from(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .limit(1);
    if (!targetVch) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });

    const [ent] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (ent) {
      const ef = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
      if (ef.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) && targetVch.posting_date <= ef.booksLockedUntil) {
        return NextResponse.json(
          {
            error: `SAP OB52 Period Lock: Books for ${ent.name} are frozen up to ${ef.booksLockedUntil}. Cannot modify GST metadata on voucher dated ${targetVch.posting_date}.`,
          },
          { status: 403 }
        );
      }
    }

    const updates: Partial<typeof vouchers.$inferInsert> = {
      gst_uncertain_reason: "",
      gst_recon_status: "PENDING",
    };
    if (typeof body.partyGstin === "string") updates.party_gstin = body.partyGstin.trim().toUpperCase().slice(0, 15);
    if (typeof body.placeOfSupply === "string") updates.place_of_supply = body.placeOfSupply.trim();
    if (typeof body.billOfEntryNo === "string") {
      updates.bill_of_entry_no = body.billOfEntryNo.trim();
      if (body.billOfEntryNo.trim()) updates.is_import = true;
    }
    if (typeof body.portCode === "string") updates.port_code = body.portCode.trim().toUpperCase();
    if (typeof body.isEligibleForItc === "boolean") updates.is_eligible_for_itc = body.isEligibleForItc;
    if (body.markExcluded === true) {
      updates.gst_return_section = "EXCLUDED";
      updates.gst_recon_status = "NOT_APPLICABLE";
    }

    const [updated] = await db
      .update(vouchers)
      .set(updates)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .returning();

    if (!updated) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
    return NextResponse.json({ ok: true, voucher: updated });
  }

  if (body?.action === "set_effective_date") {
    const voucherId = String(body.voucherId || "");
    const effDate = String(body.effectiveDate || "").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(voucherId) || !/^\d{4}-\d{2}-\d{2}$/.test(effDate)) {
      return NextResponse.json({ error: "Valid voucherId UUID and effectiveDate (YYYY-MM-DD) required" }, { status: 400 });
    }
    const [targetVch] = await db
      .select({ id: vouchers.id, posting_date: vouchers.posting_date })
      .from(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .limit(1);
    if (!targetVch) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
    const [ent] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (ent) {
      const ef = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
      if (ef.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) && targetVch.posting_date <= ef.booksLockedUntil) {
        return NextResponse.json({ error: `SAP OB52 Period Lock: Books frozen up to ${ef.booksLockedUntil}.` }, { status: 403 });
      }
    }
    const [y, m] = effDate.split("-");
    const [updated] = await db
      .update(vouchers)
      .set({ effective_date: effDate, gst_portal_period: `${m}${y}` })
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .returning();
    return NextResponse.json({ ok: true, voucher: updated });
  }

  if (body?.action === "set_gst_status") {
    const voucherId = String(body.voucherId || "");
    const nextStatus = String(body.gstReconStatus || "").toUpperCase();
    const allowed = new Set(["RECONCILED", "MISMATCHED", "PERIOD_MISMATCH", "BOOKS_ONLY", "PENDING", "NOT_APPLICABLE"]);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(voucherId) || !allowed.has(nextStatus)) {
      return NextResponse.json({ error: "Valid voucherId and gstReconStatus required" }, { status: 400 });
    }
    const [targetVch] = await db
      .select({ id: vouchers.id, posting_date: vouchers.posting_date })
      .from(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .limit(1);
    if (!targetVch) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
    const [ent] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (ent) {
      const ef = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
      if (ef.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) && targetVch.posting_date <= ef.booksLockedUntil) {
        return NextResponse.json({ error: `SAP OB52 Period Lock: Books frozen up to ${ef.booksLockedUntil}.` }, { status: 403 });
      }
    }
    const [updated] = await db
      .update(vouchers)
      .set({
        gst_recon_status: nextStatus,
        ...(nextStatus === "NOT_APPLICABLE" ? { gst_return_section: "EXCLUDED" } : {}),
        ...(nextStatus === "RECONCILED" ? { gst_uncertain_reason: "" } : {}),
      })
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId)))
      .returning();
    return NextResponse.json({ ok: true, voucher: updated });
  }

  if (body?.action === "sync_voucher_statuses") {
    const items = Array.isArray(body.updates)
      ? (body.updates as Array<{ voucherId?: string; status?: string }>).slice(0, 2000)
      : [];
    const allowed = new Set(["RECONCILED", "MISMATCHED", "PERIOD_MISMATCH", "BOOKS_ONLY", "PENDING"]);
    let updatedCount = 0;
    const byStatus = new Map<string, string[]>();
    for (const it of items) {
      const vid = String(it.voucherId || "");
      const st = String(it.status || "").toUpperCase();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(vid) || !allowed.has(st)) continue;
      const arr = byStatus.get(st) ?? [];
      arr.push(vid);
      byStatus.set(st, arr);
    }
    for (const [st, ids] of byStatus.entries()) {
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        await db
          .update(vouchers)
          .set({ gst_recon_status: st })
          .where(and(eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, entityId), inArray(vouchers.id, chunk)));
        updatedCount += chunk.length;
      }
    }
    return NextResponse.json({ ok: true, updatedCount });
  }

  if (body?.action === "update_ims_action") {
    const portalRecordId = String(body.portalRecordId || "");
    const imsAction = String(body.imsAction || "ACCEPT").toUpperCase();
    if (imsAction !== "ACCEPT" && imsAction !== "REJECT" && imsAction !== "PENDING") {
      return NextResponse.json({ error: "imsAction must be ACCEPT, REJECT, or PENDING." }, { status: 400 });
    }
    const acceptAndCreateVoucher = Boolean(body.acceptAndCreateVoucher);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(portalRecordId)) {
      return NextResponse.json({ error: "Valid portalRecordId UUID required" }, { status: 400 });
    }
    if (acceptAndCreateVoucher && !access.permissions.canPost && access.role !== "MASTER_ADMIN") {
      return NextResponse.json(
        { error: "RBAC: posting authority required to auto-book IMS portal invoices into books." },
        { status: 403 }
      );
    }

    const [rec] = await db
      .select()
      .from(gstPortalRecords)
      .where(
        and(
          eq(gstPortalRecords.id, portalRecordId),
          eq(gstPortalRecords.tenant_id, tenantId),
          eq(gstPortalRecords.entity_id, entityId)
        )
      )
      .limit(1);
    if (!rec) return NextResponse.json({ error: "Portal record not found for this company" }, { status: 404 });

    let createdVoucherId: string | null = rec.matched_voucher_id;
    let updatedRec: typeof gstPortalRecords.$inferSelect | undefined;
    if (acceptAndCreateVoucher && imsAction === "ACCEPT" && !rec.matched_voucher_id) {
      const [ent] = await db
        .select()
        .from(entities)
        .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
        .limit(1);
      const candidateIso = /^\d{2}[-/]\d{2}[-/]\d{4}$/.test(rec.idt)
        ? `${rec.idt.slice(6, 10)}-${rec.idt.slice(3, 5)}-${rec.idt.slice(0, 2)}`
        : /^\d{4}-\d{2}-\d{2}$/.test(rec.idt)
          ? rec.idt
          : "";
      const isRealIsoDate = (d: string) => {
        const m = d.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!m) return false;
        const y = Number(m[1]), mo = Number(m[2]), day = Number(m[3]);
        const dt = new Date(Date.UTC(y, mo - 1, day));
        return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === day;
      };
      const isoDate = candidateIso && isRealIsoDate(candidateIso)
        ? candidateIso
        : new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
      if (ent) {
        const ef = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
        if (ef.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) && isoDate <= ef.booksLockedUntil) {
          return NextResponse.json(
            {
              error: `SAP OB52 Period Lock: Books for ${ent.name} are frozen up to ${ef.booksLockedUntil}. Cannot auto-book IMS invoice dated ${isoDate}.`,
            },
            { status: 403 }
          );
        }
      }

      const accounts = await db
        .select()
        .from(chartOfAccounts)
        .where(and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, entityId)));
      const purchaseAcc = accounts.find((a) => a.gl_code === "510100") ?? accounts.find((a) => a.account_group === "EXPENSE");
      const gstAcc =
        accounts.find((a) => a.gl_code === "120100" && !isOutputGstLedger(a)) ??
        accounts.find((a) => a.account_group === "ASSET" && isExplicitInputCreditGstLedger(a)) ??
        accounts.find((a) => a.account_group === "ASSET" && /\bgst\b/i.test(a.name) && !isOutputGstLedger(a)) ??
        accounts.find((a) => /\binput\s*(?:gst|igst|cgst|sgst)\b/i.test(a.name) && !isOutputGstLedger(a));
      const apAcc = accounts.find((a) => a.gl_code === "200100") ?? accounts.find((a) => a.account_group === "LIABILITY");

      if (!purchaseAcc || !apAcc) {
        return NextResponse.json(
          { error: "Cannot auto-book portal invoice: missing Purchase or Payables ledger in COA." },
          { status: 400 }
        );
      }

      const txval = Number(Number(rec.txval || 0).toFixed(2));
      const gstTotal = Number(
        (Number(rec.iamt || 0) + Number(rec.camt || 0) + Number(rec.samt || 0) + Number(rec.csamt || 0)).toFixed(2)
      );
      const grandTotal = Number((txval + gstTotal).toFixed(2));
      if (!Number.isFinite(txval) || !Number.isFinite(gstTotal) || txval < 0 || gstTotal < 0 || grandTotal <= 0) {
        return NextResponse.json(
          { error: "Cannot auto-book negative or zero-value portal record as Purchase voucher (book credit/debit note manually)." },
          { status: 400 }
        );
      }

      let alreadyBooked = false;
      await db.transaction(async (tx) => {
        const [vCreated] = await tx
          .insert(vouchers)
          .values({
            tenant_id: tenantId,
            entity_id: entityId,
            voucher_number: `PUR-IMS-${rec.inum.slice(0, 17)}-${portalRecordId.slice(0, 6).toUpperCase()}`,
            voucher_type: "PURCHASE",
            voucher_sub_type: "IMS Accepted Portal Purchase",
            posting_date: isoDate,
            supplier_invoice_no: rec.inum,
            supplier_invoice_date: isoDate,
            party_name: rec.party_name || rec.ctin,
            party_gstin: rec.ctin,
            place_of_supply: rec.pos,
            taxable_amount: txval.toFixed(2),
            gst_amount: gstTotal.toFixed(2),
            igst_amount: Number(rec.iamt || 0).toFixed(2),
            cgst_amount: Number(rec.camt || 0).toFixed(2),
            sgst_amount: Number(rec.samt || 0).toFixed(2),
            cess_amount: Number(rec.csamt || 0).toFixed(2),
            total_amount: grandTotal.toFixed(2),
            gst_recon_status: "RECONCILED",
            gst_portal_period: rec.ret_period,
            status: "POSTED",
            narration: `Auto-booked from ${rec.return_type} Portal / IMS Accept`,
            created_by: user.email ?? user.id,
          })
          .returning({ id: vouchers.id });

        // Atomic claim prevents double-click duplicate POSTED vouchers
        const [claimed] = await tx
          .update(gstPortalRecords)
          .set({
            ims_action: imsAction,
            matched_voucher_id: vCreated.id,
            recon_status: "RECONCILED",
            updated_at: new Date(),
          })
          .where(
            and(
              eq(gstPortalRecords.id, portalRecordId),
              eq(gstPortalRecords.tenant_id, tenantId),
              eq(gstPortalRecords.entity_id, entityId),
              isNull(gstPortalRecords.matched_voucher_id)
            )
          )
          .returning();

        if (!claimed) {
          alreadyBooked = true;
          throw new Error("IMS_ALREADY_BOOKED");
        }

        createdVoucherId = vCreated.id;
        updatedRec = claimed;
        const lines: Array<typeof journalLines.$inferInsert> = [
          {
            voucher_id: vCreated.id,
            tenant_id: tenantId,
            entity_id: entityId,
            account_id: purchaseAcc.id,
            line_no: 1,
            debit: txval.toFixed(2),
            credit: "0.00",
            description: `Purchase against ${rec.inum}`,
          },
        ];
        if (gstTotal > 0 && gstAcc) {
          lines.push({
            voucher_id: vCreated.id,
            tenant_id: tenantId,
            entity_id: entityId,
            account_id: gstAcc.id,
            line_no: 2,
            debit: gstTotal.toFixed(2),
            credit: "0.00",
            description: `Input GST against ${rec.inum}`,
          });
        } else if (gstTotal > 0) {
          lines[0].debit = grandTotal.toFixed(2);
        }
        lines.push({
          voucher_id: vCreated.id,
          tenant_id: tenantId,
          entity_id: entityId,
          account_id: apAcc.id,
          line_no: lines.length + 1,
          debit: "0.00",
          credit: grandTotal.toFixed(2),
          is_party_ledger: true,
          description: `Payable to ${rec.party_name || rec.ctin}`,
        });
        await tx.insert(journalLines).values(lines);
      }).catch((err: unknown) => {
        if (err instanceof Error && err.message === "IMS_ALREADY_BOOKED") return;
        throw err;
      });

      if (alreadyBooked) {
        return NextResponse.json(
          { error: "This portal invoice was already booked concurrently." },
          { status: 409 }
        );
      }
    }

    if (!updatedRec) {
      const [u] = await db
        .update(gstPortalRecords)
        .set({
          ims_action: imsAction,
          matched_voucher_id: createdVoucherId,
          recon_status: createdVoucherId ? "RECONCILED" : rec.recon_status,
          updated_at: new Date(),
        })
        .where(
          and(
            eq(gstPortalRecords.id, portalRecordId),
            eq(gstPortalRecords.tenant_id, tenantId),
            eq(gstPortalRecords.entity_id, entityId)
          )
        )
        .returning();
      updatedRec = u;
    }

    return NextResponse.json({ ok: true, portalRecord: updatedRec, createdVoucherId });
  }

  if (body?.action === "set_gst_reg_date" || body?.action === "refresh_gst_reg_date") {
    if (!access.permissions.canPost && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "RBAC: posting authority required to update GST Registration Date." }, { status: 403 });
    }
    const [ent] = await db
      .select({ id: entities.id, gstin: entities.gstin, feature_flags: entities.feature_flags })
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (!ent) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

    if (body.action === "set_gst_reg_date") {
      const parsedIso = parseGstDateToIso(String(body.gstRegistrationDate || ""));
      if (!parsedIso) {
        return NextResponse.json(
          { error: "Enter a valid GST Registration Date on or after 01-07-2017 (DD-MM-YYYY or YYYY-MM-DD)." },
          { status: 400 }
        );
      }
      await saveEntityGstRegistrationDate(ent.id, parsedIso);
      return NextResponse.json({ ok: true, gstRegistrationDate: parsedIso, source: "MANUAL" });
    }

    const cleanGstin = (ent.gstin || "").trim().toUpperCase();
    if (!/^[0-9A-Z]{15}$/.test(cleanGstin)) {
      return NextResponse.json({ error: "Company does not have a valid 15-character GSTIN configured." }, { status: 400 });
    }
    const { regDateIso, source } = await resolveEntityGstRegistrationDate({
      entityId: ent.id,
      gstin: cleanGstin,
      allowLookup: true,
      forceRefresh: true,
    });
    if (!regDateIso) {
      return NextResponse.json(
        { error: "Could not retrieve GST Registration Date from GSTN API right now. You can enter it manually using Edit." },
        { status: 502 }
      );
    }
    return NextResponse.json({ ok: true, gstRegistrationDate: regDateIso, source });
  }

  return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
}
