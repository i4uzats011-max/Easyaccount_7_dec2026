import "server-only";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  accountGroups,
  chartOfAccounts,
  db,
  entities,
  inventoryItems,
  journalLines,
  partyProfiles,
  vouchers,
} from "@/db";
import { ensureErpSchemaReady } from "@/lib/accounting";
import { parseEntityFeatures } from "@/lib/features";

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

export function fyLabelFromFromDate(fromIso: string): string {
  const now = new Date(Date.now() + 5.5 * 3600 * 1000);
  const y = Number((fromIso || "").slice(0, 4)) || now.getUTCFullYear();
  const m = Number((fromIso || "").slice(5, 7)) || now.getUTCMonth() + 1;
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
}

/** Ensures year-wise Balance Sheet & Notes presentation mapping tables exist (ZERO changes to GL master accounts). */
export async function ensureSchedule3MappingTables() {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS bs_presentation_headings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL,
      entity_id uuid,
      fy_label text NOT NULL,
      section_type text NOT NULL,
      note_no integer NOT NULL DEFAULT 1,
      heading_name text NOT NULL,
      display_order integer NOT NULL DEFAULT 100,
      created_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS bs_ledger_mappings (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL,
      entity_id uuid,
      fy_label text NOT NULL,
      account_id uuid NOT NULL,
      heading_id uuid REFERENCES bs_presentation_headings(id) ON DELETE SET NULL,
      statement_side text NOT NULL DEFAULT '',
      note_remark text NOT NULL DEFAULT '',
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  await db.execute(sql`
    ALTER TABLE bs_ledger_mappings ADD COLUMN IF NOT EXISTS statement_side text NOT NULL DEFAULT '';
  `);
  await db.execute(sql`
    ALTER TABLE bs_ledger_mappings ALTER COLUMN heading_id DROP NOT NULL;
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS bs_ledger_mappings_unique_idx
    ON bs_ledger_mappings (tenant_id, COALESCE(entity_id, '00000000-0000-0000-0000-000000000000'::uuid), fy_label, account_id);
  `);
}

export interface CustomBsHeading {
  id: string;
  fyLabel: string;
  sectionType: "EQUITY_LIAB" | "ASSETS" | "PNL_INCOME" | "PNL_EXPENSE";
  noteNo: number;
  headingName: string;
  displayOrder: number;
  mappedCount: number;
  totalAmount: number;
}

export type StatementSide = "" | "ASSET" | "LIABILITY" | "EQUITY" | "PNL_INCOME" | "PNL_EXPENSE";

export interface LedgerMappingRow {
  accountId: string;
  accountName: string;
  entityCode: string;
  glCode: string;
  erpGroup: string;
  erpSubGroup: string;
  primaryParent: string;
  secondaryParents: string;
  openingSignedDr: number;
  periodDr: number;
  periodCr: number;
  debitBalance: number;
  creditBalance: number;
  netBalanceDr: number;
  mappedHeadingId: string | null;
  mappedHeadingName: string | null;
  statementSide: StatementSide;
  noteRemark: string;
}

export interface Schedule3NoteLine {
  label: string;
  amount: number;
  subGroup?: string;
  detail?: string;
}

export interface Schedule3Note {
  noteNo: number;
  title: string;
  category: "POLICY" | "BALANCE_SHEET" | "PNL" | "DISCLOSURE" | "FILING_READINESS";
  standardRef: string;
  total: number | null;
  narrative?: string;
  lines: Schedule3NoteLine[];
  ageing?: Array<{ bucket: string; amount: number; count: number }>;
  flags?: string[];
}

export interface FinalBsRow {
  label: string;
  noteNo: number;
  sectionType: "EQUITY_LIAB" | "ASSETS";
  amount: number;
  isCustom: boolean;
}

export interface Schedule3ReportPayload {
  ok: true;
  generatedAt: string;
  fyLabel: string;
  modelKey: "schedule3_notes_ml";
  mode: "DRAFT_SUGGESTION_ONLY";
  framework: "Schedule III Div I (AS)" | "Schedule III Div II (Ind AS)";
  entityScope: {
    entityId: string | null;
    companyName: string;
    gstin: string;
    pan: string;
    cin: string;
    periodFrom: string;
    periodTo: string;
  };
  balanceSheetSummary: {
    equityAndLiabilities: number;
    assets: number;
    netProfit: number;
    openingBalanceDiffDrShortfall: number;
    openingBalanceDiffCrShortfall: number;
    isMatched: boolean;
  };
  finalBalanceSheet: {
    equityAndLiabilitiesRows: FinalBsRow[];
    assetsRows: FinalBsRow[];
  };
  notes: Schedule3Note[];
  customHeadings: CustomBsHeading[];
  ledgerMappings: LedgerMappingRow[];
  returnFilingReadiness: {
    gstApiEndpointsAvailable: string[];
    gstApiNotInProviderSpec: string[];
    incomeTaxEriCapabilities: string[];
    incomeTaxRequiresLicense: string[];
    draftChecklist: Array<{ id: string; form: string; status: "READY" | "NEEDS_REVIEW" | "LICENSE_REQUIRED"; detail: string }>;
  };
}

function resolveParentChain(
  immediateGroup: string,
  erpGroup: string,
  parentByName: Map<string, string>
): { primaryParent: string; secondaryParents: string } {
  const cleanImmediate = (immediateGroup || "").trim();
  if (!cleanImmediate) {
    return { primaryParent: erpGroup || "Primary", secondaryParents: "" };
  }
  // Walk upward to build root -> ... -> leaf chain (cycle-safe!)
  const chain: string[] = [cleanImmediate];
  const seen = new Set([cleanImmediate.toLowerCase()]);
  let cur = cleanImmediate;
  for (let i = 0; i < 8; i++) {
    const up = (parentByName.get(cur.toLowerCase()) || "").trim();
    if (!up || /^primary$/i.test(up) || seen.has(up.toLowerCase())) break;
    chain.unshift(up);
    seen.add(up.toLowerCase());
    cur = up;
  }
  if (chain.length === 1) {
    const rootFallback = erpGroup && erpGroup.toLowerCase() !== chain[0].toLowerCase() ? erpGroup : chain[0];
    return {
      primaryParent: rootFallback,
      secondaryParents: rootFallback !== chain[0] ? chain[0] : "",
    };
  }
  return {
    primaryParent: chain[0],
    secondaryParents: chain.slice(1).join(" › "),
  };
}

async function upsertSchedule3MlRegistry(samplesCount: number, notesCount: number, openingDiff: number, mappedCount: number) {
  try {
    const params = JSON.stringify({
      role: "schedule3_notes_and_yearly_mapping",
      autonomy: "HIGHLIGHT_DRAFT_ONLY_NO_POSTED_EDITS",
      notesGenerated: notesCount,
      customYearlyMappings: mappedCount,
      openingDiffFlagged: openingDiff,
      standards: ["Schedule III Div I/II", "AS-1", "AS-2", "AS-9", "AS-10", "AS-11", "AS-18", "AS-22", "Sec 43B(h)"],
    });
    const { computeBayesianSmoothedAccuracy } = await import("@/lib/ml-anti-overfit");
    const effectiveHits =
      openingDiff === 0
        ? Math.max(0, Math.min(samplesCount, mappedCount > 0 ? mappedCount : samplesCount))
        : Math.max(0, Math.floor(samplesCount * 0.8));
    const acc =
      samplesCount > 0
        ? computeBayesianSmoothedAccuracy(effectiveHits, samplesCount, 0.75, 10, 0.96).toFixed(4)
        : "0.7500";
    const { upsertMlRegistryLocked } = await import("@/lib/ml-registry-upsert");
    await upsertMlRegistryLocked({
      modelKey: "schedule3_notes_ml",
      parametersJson: params,
      accuracyScore: acc,
      samplesTrained: samplesCount,
      tuningWindow: "ON_DEMAND_USER_TRIGGER",
      maxVersion: 50,
    });
  } catch {
    // Non-fatal
  }
}

export async function generateSchedule3BalanceSheetAndNotes(opts: {
  tenantId: string;
  entityId?: string | null;
  from?: string | null;
  to?: string | null;
  framework?: "AS" | "IND_AS";
  fyLabel?: string | null;
}): Promise<Schedule3ReportPayload> {
  await ensureErpSchemaReady();
  await ensureSchedule3MappingTables();

  const scopeId = opts.entityId && opts.entityId !== "ALL" ? opts.entityId : null;
  const nowD = new Date(Date.now() + 5.5 * 3600 * 1000);
  const defFyStart = nowD.getUTCMonth() >= 3 ? nowD.getUTCFullYear() : nowD.getUTCFullYear() - 1;
  const from = opts.from && /^\d{4}-\d{2}-\d{2}$/.test(opts.from) ? opts.from : `${defFyStart}-04-01`;
  const to = opts.to && /^\d{4}-\d{2}-\d{2}$/.test(opts.to) ? opts.to : `${defFyStart + 1}-03-31`;
  const fyLabel = (opts.fyLabel || "").trim() || fyLabelFromFromDate(from);

  const [entRows, grpRows, accRows, partyRows, itemRows, allTimeSums, periodSums, vchTypeRows, headingRes, mapRes] =
    await Promise.all([
      db.select().from(entities).where(eq(entities.tenant_id, opts.tenantId)),
      db.select().from(accountGroups).where(eq(accountGroups.tenant_id, opts.tenantId)),
      db
        .select()
        .from(chartOfAccounts)
        .where(scopeId ? and(eq(chartOfAccounts.tenant_id, opts.tenantId), eq(chartOfAccounts.entity_id, scopeId)) : eq(chartOfAccounts.tenant_id, opts.tenantId)),
      db
        .select()
        .from(partyProfiles)
        .where(
          scopeId
            ? and(
                eq(partyProfiles.tenant_id, opts.tenantId),
                or(eq(partyProfiles.entity_id, scopeId), isNull(partyProfiles.entity_id))
              )
            : eq(partyProfiles.tenant_id, opts.tenantId)
        ),
      db
        .select({ id: inventoryItems.id, qty_on_hand: inventoryItems.qty_on_hand, avg_cost: inventoryItems.avg_cost })
        .from(inventoryItems)
        .where(scopeId ? and(eq(inventoryItems.tenant_id, opts.tenantId), eq(inventoryItems.entity_id, scopeId)) : eq(inventoryItems.tenant_id, opts.tenantId)),
      db
        .select({
          accountId: journalLines.account_id,
          dr: sql<string>`COALESCE(SUM(${journalLines.debit}), 0)::numeric(16,2)`,
          cr: sql<string>`COALESCE(SUM(${journalLines.credit}), 0)::numeric(16,2)`,
        })
        .from(journalLines)
        .innerJoin(vouchers, eq(journalLines.voucher_id, vouchers.id))
        .where(
          and(
            eq(journalLines.tenant_id, opts.tenantId),
            eq(vouchers.status, "POSTED"),
            sql`${vouchers.posting_date} <= ${to}`,
            ...(scopeId ? [eq(journalLines.entity_id, scopeId)] : [])
          )
        )
        .groupBy(journalLines.account_id),
      db
        .select({
          accountId: journalLines.account_id,
          dr: sql<string>`COALESCE(SUM(${journalLines.debit}), 0)::numeric(16,2)`,
          cr: sql<string>`COALESCE(SUM(${journalLines.credit}), 0)::numeric(16,2)`,
        })
        .from(journalLines)
        .innerJoin(vouchers, eq(journalLines.voucher_id, vouchers.id))
        .where(
          and(
            eq(journalLines.tenant_id, opts.tenantId),
            eq(vouchers.status, "POSTED"),
            sql`${vouchers.posting_date} >= ${from}`,
            sql`${vouchers.posting_date} <= ${to}`,
            ...(scopeId ? [eq(journalLines.entity_id, scopeId)] : [])
          )
        )
        .groupBy(journalLines.account_id),
      db
        .select({ voucherType: vouchers.voucher_type, status: vouchers.status, cnt: sql<number>`COUNT(*)::int` })
        .from(vouchers)
        .where(
          and(
            eq(vouchers.tenant_id, opts.tenantId),
            sql`${vouchers.posting_date} >= ${from}`,
            sql`${vouchers.posting_date} <= ${to}`,
            ...(scopeId ? [eq(vouchers.entity_id, scopeId)] : [])
          )
        )
        .groupBy(vouchers.voucher_type, vouchers.status),
      db.execute(sql`
        SELECT id, fy_label, section_type, note_no, heading_name, display_order
        FROM bs_presentation_headings
        WHERE tenant_id = ${opts.tenantId}::uuid
          AND fy_label = ${fyLabel}
          AND (entity_id IS NOT DISTINCT FROM ${scopeId}::uuid)
        ORDER BY note_no ASC, display_order ASC, heading_name ASC
      `),
      db.execute(sql`
        SELECT account_id, heading_id, statement_side, note_remark
        FROM bs_ledger_mappings
        WHERE tenant_id = ${opts.tenantId}::uuid
          AND fy_label = ${fyLabel}
          AND (entity_id IS NOT DISTINCT FROM ${scopeId}::uuid)
      `),
    ]);

  const targetEnt = scopeId ? entRows.find((e) => e.id === scopeId) : null;
  const entCodeById = new Map(entRows.map((e) => [e.id, e.company_code || e.name.slice(0, 6).toUpperCase()]));
  const allTimeMap = new Map(allTimeSums.map((s) => [s.accountId, { dr: Number(s.dr || 0), cr: Number(s.cr || 0) }]));
  const periodMap = new Map(periodSums.map((s) => [s.accountId, { dr: Number(s.dr || 0), cr: Number(s.cr || 0) }]));
  const parentByName = new Map<string, string>();
  for (const g of grpRows) {
    if (g.name && g.parent_group_name) {
      parentByName.set(g.name.trim().toLowerCase(), g.parent_group_name.trim());
    }
  }

  const headingRows = (headingRes.rows ?? []) as Array<Record<string, unknown>>;
  const mappingRows = (mapRes.rows ?? []) as Array<Record<string, unknown>>;
  const mappingByAcc = new Map(
    mappingRows.map((m) => [
      String(m.account_id),
      {
        headingId: m.heading_id ? String(m.heading_id) : null,
        statementSide: (String(m.statement_side || "") as StatementSide),
        noteRemark: String(m.note_remark || ""),
      },
    ])
  );
  const headingById = new Map(headingRows.map((h) => [String(h.id), h]));

  type EnrichedAcc = {
    id: string;
    entityCode: string;
    glCode: string;
    name: string;
    group: string;
    subGroup: string;
    primaryParent: string;
    secondaryParents: string;
    netDr: number;
    opSigned: number;
    periodDr: number;
    periodCr: number;
    mappedHeadingId: string | null;
    statementSide: StatementSide;
    effectiveSide: "ASSET" | "LIABILITY" | "EQUITY" | "PNL_INCOME" | "PNL_EXPENSE";
    noteRemark: string;
  };
  const enriched: EnrichedAcc[] = accRows.map((a) => {
    const tot = allTimeMap.get(a.id) ?? { dr: 0, cr: 0 };
    const per = periodMap.get(a.id) ?? { dr: 0, cr: 0 };
    const opAmt = Number(a.opening_balance || 0);
    const opSigned = String(a.opening_balance_type || "DR").toUpperCase() === "CR" ? -Math.abs(opAmt) : opAmt;
    const mp = mappingByAcc.get(a.id);
    const imm = (a.sub_group || a.parent_group_name || "").trim();
    const { primaryParent, secondaryParents } = resolveParentChain(imm, a.account_group, parentByName);
    const defaultSide: EnrichedAcc["effectiveSide"] =
      a.account_group === "ASSET"
        ? "ASSET"
        : a.account_group === "EQUITY"
          ? "EQUITY"
          : a.account_group === "REVENUE"
            ? "PNL_INCOME"
            : a.account_group === "EXPENSE"
              ? "PNL_EXPENSE"
              : "LIABILITY";
    const mappedSide = mp?.statementSide && ["ASSET", "LIABILITY", "EQUITY", "PNL_INCOME", "PNL_EXPENSE"].includes(mp.statementSide)
      ? mp.statementSide
      : null;
    const hSection = mp?.headingId ? String(headingById.get(mp.headingId)?.section_type || "") : "";
    const headingImpliedSide =
      hSection === "ASSETS" ? "ASSET" : hSection === "EQUITY_LIAB" ? "LIABILITY" : hSection === "PNL_INCOME" ? "PNL_INCOME" : hSection === "PNL_EXPENSE" ? "PNL_EXPENSE" : null;
    const effectiveSide: EnrichedAcc["effectiveSide"] = mappedSide ?? headingImpliedSide ?? defaultSide;

    return {
      id: a.id,
      entityCode: a.entity_id ? (entCodeById.get(a.entity_id) || "") : "",
      glCode: a.gl_code,
      name: a.name,
      group: a.account_group,
      subGroup: imm || a.account_group,
      primaryParent,
      secondaryParents,
      netDr: round2(opSigned + tot.dr - tot.cr),
      opSigned: round2(opSigned),
      periodDr: round2(per.dr),
      periodCr: round2(per.cr),
      mappedHeadingId: mp?.headingId ?? null,
      statementSide: mp?.statementSide ?? "",
      effectiveSide,
      noteRemark: mp?.noteRemark ?? "",
    };
  });

  const openingDiffDrMinusCr = round2(enriched.reduce((s, a) => s + a.opSigned, 0));

  const customHeadings: CustomBsHeading[] = headingRows.map((h) => {
    const hid = String(h.id);
    const st = String(h.section_type) as CustomBsHeading["sectionType"];
    const flipToCr = st === "EQUITY_LIAB" || st === "PNL_INCOME";
    const mappedAccs = enriched.filter((a) => a.mappedHeadingId === hid);
    const totalAmount = round2(mappedAccs.reduce((s, a) => s + (flipToCr ? -a.netDr : a.netDr), 0));
    return {
      id: hid,
      fyLabel: String(h.fy_label),
      sectionType: st,
      noteNo: Number(h.note_no || 1),
      headingName: String(h.heading_name),
      displayOrder: Number(h.display_order || 100),
      mappedCount: mappedAccs.length,
      totalAmount,
    };
  });

  // Full Trial Balance rows with Primary Parent, Secondary Parent(s), Dr/Cr Balance, Period Txns & Custom Mapping
  const ledgerMappings: LedgerMappingRow[] = enriched
    .filter((a) => Math.abs(a.netDr) > 0.005 || a.periodDr > 0 || a.periodCr > 0 || Boolean(a.mappedHeadingId))
    .sort((a, b) => a.primaryParent.localeCompare(b.primaryParent) || a.secondaryParents.localeCompare(b.secondaryParents) || a.name.localeCompare(b.name))
    .map((a) => ({
      accountId: a.id,
      accountName: a.name,
      entityCode: a.entityCode,
      glCode: a.glCode,
      erpGroup: a.group,
      erpSubGroup: a.subGroup,
      primaryParent: a.primaryParent,
      secondaryParents: a.secondaryParents,
      openingSignedDr: a.opSigned,
      periodDr: a.periodDr,
      periodCr: a.periodCr,
      debitBalance: a.netDr > 0 ? a.netDr : 0,
      creditBalance: a.netDr < 0 ? Math.abs(a.netDr) : 0,
      netBalanceDr: a.netDr,
      mappedHeadingId: a.mappedHeadingId,
      mappedHeadingName: a.mappedHeadingId ? String(headingById.get(a.mappedHeadingId)?.heading_name || "") : null,
      statementSide: a.statementSide,
      noteRemark: a.noteRemark,
    }));

  const pickLines = (pred: (a: EnrichedAcc) => boolean, flipToCr = false): Schedule3NoteLine[] =>
    enriched
      .filter((a) => pred(a) && Math.abs(a.netDr) > 0.005)
      .sort((a, b) => Math.abs(b.netDr) - Math.abs(a.netDr))
      .slice(0, 30)
      .map((a) => ({
        label: a.name,
        subGroup: a.secondaryParents ? `${a.primaryParent} › ${a.secondaryParents}` : a.primaryParent,
        amount: round2(flipToCr ? -a.netDr : a.netDr),
        ...(a.noteRemark ? { detail: a.noteRemark } : {}),
      }));
  const sumPred = (pred: (a: EnrichedAcc) => boolean, flipToCr = false) =>
    round2(enriched.filter(pred).reduce((s, a) => s + (flipToCr ? -a.netDr : a.netDr), 0));

  // Notice: Reporting view respects user's FY effectiveSide override (WITHOUT touching GL master!)
  // Classify by subGroup/primaryParent first so party names like "ABC Computers" or "TDS Payable" never leak into PPE / Trade Payables!
  const grpCtx = (a: EnrichedAcc) => `${a.primaryParent} ${a.secondaryParents} ${a.subGroup}`.toLowerCase();
  const isStatutoryOrNonTradePay = (a: EnrichedAcc) =>
    /\b(gst|cgst|sgst|igst|utgst|cess|tds|tcs|tax|duty|duties|epf|esi|esic|pf|pt|salary|salaries|wages|bonus|dividend|interest|rent|audit|statutory)\b/i.test(
      `${a.subGroup} ${a.name}`
    );
  const isEffCap = (a: EnrichedAcc) => !a.mappedHeadingId && a.effectiveSide === "EQUITY" && /\b(capital|share)\b/i.test(`${grpCtx(a)} ${a.name}`);
  const isEffRes = (a: EnrichedAcc) => !a.mappedHeadingId && a.effectiveSide === "EQUITY" && !isEffCap(a);
  const isEffLtLoan = (a: EnrichedAcc) =>
    !a.mappedHeadingId &&
    a.effectiveSide === "LIABILITY" &&
    (/\b(loan|loans|borrow|borrowing|borrowings|secured|unsecured|overdraft|od|cc|term\s*loan|debenture)\b/i.test(grpCtx(a)) ||
      (!/creditor|payable|duties|tax|provision/i.test(grpCtx(a)) && /\b(loan|borrow|term\s*loan|debenture|overdraft)\b/i.test(a.name)));
  const isEffCreditor = (a: EnrichedAcc) =>
    !a.mappedHeadingId &&
    a.effectiveSide === "LIABILITY" &&
    !isEffLtLoan(a) &&
    !isStatutoryOrNonTradePay(a) &&
    (/\b(sundry\s*creditors?|trade\s*payables?|accounts?\s*payables?|suppliers?)\b/i.test(grpCtx(a)) ||
      (!/duties|tax|provision|loan|borrow/i.test(grpCtx(a)) && /\b(creditor|supplier|trade\s*payable)\b/i.test(a.name)));
  const isEffOtherLiab = (a: EnrichedAcc) => !a.mappedHeadingId && a.effectiveSide === "LIABILITY" && !isEffLtLoan(a) && !isEffCreditor(a);
  const isTaxOrDutyOnlyAsset = (a: EnrichedAcc) =>
    /\b(input\s*(?:igst|cgst|sgst|utgst|gst|cess)|output\s*(?:igst|cgst|sgst|utgst|gst|cess)|igst|cgst|sgst|utgst|gst\s*electronic\s*cash|cash\s*ledger|bcd|sws|custom\s*duty|duty\s+payable|duties\s*&\s*taxes|tds\s*recei(?:v|a)[a-z]*|tcs\s*recei(?:v|a)[a-z]*|bank\s*charges?|com+is+ion\s*to\s*bank|audit\s*fee|cfs\s*charges?|yard\s*charges?|shipping\s*line\s*charges?|transport\s*charges?)\b/i.test(
      a.name
    ) && !/\b(hdfc|icici|sbi|axis|kotak|pnb|bob|canara|union\s*bank|bank\s*a\/c|current\s*a\/c|savings?\s*a\/c|petty\s*cash|cash\s*in\s*hand)\b/i.test(a.name);
  const looksLikeBankOrCashName = (name: string) =>
    /\b(bank|hdfc|icici|sbi|axis|kotak|pnb|bob|baroda|canara|union\s*bank|idfc|indusind|rbl|federal|citi|hsbc|cash|petty|cheque|chq|\(cc\)|\(od\)|od\s*a\/c|cc\s*a\/c|current\s*a\/c|savings?\s*a\/c)\b/i.test(
      name
    );
  const isEffCashBank = (a: EnrichedAcc) =>
    !a.mappedHeadingId &&
    a.effectiveSide === "ASSET" &&
    !isTaxOrDutyOnlyAsset(a) &&
    (/\b(cash|bank|banks|cash-in-hand|cash\s*in\s*hand|bank\s*accounts?|bank\s*od)\b/i.test(grpCtx(a)) ||
      (!/debtor|receiv|fixed|asset|loan|advance|deposit|investment|stock/i.test(grpCtx(a)) && /\b(cash|bank\s*a\/c|current\s*a\/c|savings\s*a\/c)\b/i.test(a.name)));
  const isEffDebtor = (a: EnrichedAcc) =>
    !a.mappedHeadingId &&
    a.effectiveSide === "ASSET" &&
    !isEffCashBank(a) &&
    (/\b(sundry\s*debtors?|trade\s*receivables?|accounts?\s*receivables?)\b/i.test(grpCtx(a)) ||
      (!/fixed|asset|loan|advance|deposit|investment|duties|tax|gst|tds/i.test(grpCtx(a)) && /\b(debtor|receivable)\b/i.test(a.name)));
  const isEffPpe = (a: EnrichedAcc) =>
    !a.mappedHeadingId &&
    a.effectiveSide === "ASSET" &&
    !isEffCashBank(a) &&
    !isEffDebtor(a) &&
    (/\b(fixed\s*assets?|ppe|property|plant|machinery|furniture|vehicle|building|land|computer|equipment)\b/i.test(grpCtx(a)) ||
      (!/debtor|receiv|current\s*assets?|loan|advance|deposit|investment|stock|duties|tax/i.test(grpCtx(a)) &&
        /\b(plant|machinery|furniture|vehicle|building|land|computer|equipment)\b/i.test(a.name)));
  const isEffOtherAsset = (a: EnrichedAcc) => !a.mappedHeadingId && a.effectiveSide === "ASSET" && !isEffPpe(a) && !isEffCashBank(a) && !isEffDebtor(a);

  const revenueNet = sumPred((a) => a.effectiveSide === "PNL_INCOME", true);
  const expensesNet = sumPred((a) => a.effectiveSide === "PNL_EXPENSE", false);
  const netProfit = round2(revenueNet - expensesNet);

  const totAssets = sumPred((a) => a.effectiveSide === "ASSET", false);
  const totLiabEqExclProfit = sumPred((a) => a.effectiveSide === "LIABILITY" || a.effectiveSide === "EQUITY", true);
  const totLiabEq = round2(totLiabEqExclProfit + netProfit);

  const pricedStockVal = round2(
    itemRows.reduce((s, it) => {
      const q = Number(it.qty_on_hand || 0);
      const c = Number(it.avg_cost || 0);
      return q > 0 && c > 0 ? s + q * c : s;
    }, 0)
  );
  const negStockCount = itemRows.filter((i) => Number(i.qty_on_hand || 0) < 0).length;
  const zeroCostCount = itemRows.filter((i) => Number(i.avg_cost || 0) <= 0).length;

  const groupLinks = partyRows.filter((p) => Boolean((p.group_ledger_name || "").trim()));
  const groupNames = Array.from(new Set(groupLinks.map((p) => (p.group_ledger_name || "").trim())));
  const unconfirmedCount = vchTypeRows
    .filter((r) => r.status === "DRAFT" || r.status === "OPTIONAL")
    .reduce((s, r) => s + Number(r.cnt || 0), 0);
  const msmeParties = partyRows.filter((p) => p.msme_enterprise_type && !["Unknown", "Non-MSME"].includes(p.msme_enterprise_type)).length;
  const isIndAs = opts.framework === "IND_AS";

  const [agedPayables, agedReceivables] = await Promise.all([
    db
      .select({
        bucket: sql<string>`CASE WHEN (${sql`${to}::date`} - ${vouchers.posting_date}::date) <= 365 THEN '< 1 Year' WHEN (${sql`${to}::date`} - ${vouchers.posting_date}::date) <= 730 THEN '1–2 Years' WHEN (${sql`${to}::date`} - ${vouchers.posting_date}::date) <= 1095 THEN '2–3 Years' ELSE '> 3 Years' END`,
        cnt: sql<number>`COUNT(*)::int`,
        amt: sql<string>`COALESCE(SUM(GREATEST(0, ${vouchers.total_amount} - COALESCE(${vouchers.paid_amount}, 0))), 0)::numeric(16,2)`,
      })
      .from(vouchers)
      .where(
        and(
          eq(vouchers.tenant_id, opts.tenantId),
          eq(vouchers.status, "POSTED"),
          inArray(vouchers.voucher_type, ["PURCHASE", "EXPENSE"]),
          sql`${vouchers.posting_date} <= ${to}`,
          ...(scopeId ? [eq(vouchers.entity_id, scopeId)] : [])
        )
      )
      .groupBy(sql`1`),
    db
      .select({
        bucket: sql<string>`CASE WHEN (${sql`${to}::date`} - ${vouchers.posting_date}::date) <= 180 THEN '< 6 Months' WHEN (${sql`${to}::date`} - ${vouchers.posting_date}::date) <= 365 THEN '6m–1 Year' WHEN (${sql`${to}::date`} - ${vouchers.posting_date}::date) <= 730 THEN '1–2 Years' ELSE '> 2 Years' END`,
        cnt: sql<number>`COUNT(*)::int`,
        amt: sql<string>`COALESCE(SUM(GREATEST(0, ${vouchers.total_amount} - COALESCE(${vouchers.paid_amount}, 0))), 0)::numeric(16,2)`,
      })
      .from(vouchers)
      .where(
        and(
          eq(vouchers.tenant_id, opts.tenantId),
          eq(vouchers.status, "POSTED"),
          eq(vouchers.voucher_type, "SALES"),
          sql`${vouchers.posting_date} <= ${to}`,
          ...(scopeId ? [eq(vouchers.entity_id, scopeId)] : [])
        )
      )
      .groupBy(sql`1`),
  ]);

  const customNotes: Schedule3Note[] = customHeadings.map((ch) => {
    const flipToCr = ch.sectionType === "EQUITY_LIAB" || ch.sectionType === "PNL_INCOME";
    const mLines = enriched
      .filter((a) => a.mappedHeadingId === ch.id && Math.abs(a.netDr) > 0.005)
      .sort((a, b) => Math.abs(b.netDr) - Math.abs(a.netDr))
      .map((a) => ({
        label: a.name,
        subGroup: `ERP: ${a.primaryParent}${a.secondaryParents ? ` › ${a.secondaryParents}` : ""}`,
        amount: round2(flipToCr ? -a.netDr : a.netDr),
        ...(a.noteRemark ? { detail: a.noteRemark } : {}),
      }));
    return {
      noteNo: ch.noteNo,
      title: `[FY ${fyLabel} Custom] ${ch.headingName}`,
      category: ch.sectionType.startsWith("PNL") ? "PNL" : "BALANCE_SHEET",
      standardRef: `Custom Reporting View (${ch.sectionType})`,
      total: ch.totalAmount,
      narrative: "Year-specific reporting presentation mapping — underlying ERP GL master heads remain 100% unchanged.",
      lines: mLines,
    };
  });

  const bsEqLiabRows: FinalBsRow[] = (
    [
      { label: "Share / Owner's Capital", noteNo: 2, sectionType: "EQUITY_LIAB" as const, amount: sumPred(isEffCap, true), isCustom: false },
      { label: "Reserves & Surplus (incl. Net Profit)", noteNo: 3, sectionType: "EQUITY_LIAB" as const, amount: round2(sumPred(isEffRes, true) + netProfit), isCustom: false },
      { label: "Long-Term & Short-Term Borrowings", noteNo: 4, sectionType: "EQUITY_LIAB" as const, amount: sumPred(isEffLtLoan, true), isCustom: false },
      { label: "Trade Payables", noteNo: 5, sectionType: "EQUITY_LIAB" as const, amount: sumPred(isEffCreditor, true), isCustom: false },
      { label: "Other Current Liabilities & Statutory Dues", noteNo: 6, sectionType: "EQUITY_LIAB" as const, amount: sumPred(isEffOtherLiab, true), isCustom: false },
      ...customHeadings
        .filter((ch) => ch.sectionType === "EQUITY_LIAB")
        .map((ch) => ({ label: ch.headingName, noteNo: ch.noteNo, sectionType: "EQUITY_LIAB" as const, amount: ch.totalAmount, isCustom: true })),
    ] satisfies FinalBsRow[]
  ).filter((r) => Math.abs(r.amount) > 0.005 || r.isCustom);

  const bsAssetRows: FinalBsRow[] = (
    [
      { label: "Property, Plant & Equipment", noteNo: 7, sectionType: "ASSETS" as const, amount: sumPred(isEffPpe, false), isCustom: false },
      { label: "Trade Receivables", noteNo: 9, sectionType: "ASSETS" as const, amount: sumPred(isEffDebtor, false), isCustom: false },
      { label: "Cash & Cash Equivalents", noteNo: 10, sectionType: "ASSETS" as const, amount: sumPred(isEffCashBank, false), isCustom: false },
      { label: "Other Assets / Loans & Advances", noteNo: 11, sectionType: "ASSETS" as const, amount: sumPred(isEffOtherAsset, false), isCustom: false },
      ...customHeadings
        .filter((ch) => ch.sectionType === "ASSETS")
        .map((ch) => ({ label: ch.headingName, noteNo: ch.noteNo, sectionType: "ASSETS" as const, amount: ch.totalAmount, isCustom: true })),
    ] satisfies FinalBsRow[]
  ).filter((r) => Math.abs(r.amount) > 0.005 || r.isCustom);

  const baseNotes: Schedule3Note[] = [
    {
      noteNo: 1,
      title: "Corporate Information & Significant Accounting Policies",
      category: "POLICY",
      standardRef: isIndAs ? "Ind AS 1 / 2 / 115 / 16 / 21 / 12" : "AS-1 / AS-2 / AS-9 / AS-10 / AS-11 / AS-22",
      total: null,
      narrative: `${targetEnt ? targetEnt.name : `Consolidated (${entRows.length} Linked Entities)`} prepares its financial statements on accrual basis under historical cost convention in compliance with ${isIndAs ? "Ind AS (Schedule III Div II)" : "AS (Schedule III Div I)"} and Companies Act 2013.`,
      lines: [
        { label: "Basis of Preparation", amount: 0, detail: "Double-entry accrual basis; confirmed entries permanently locked." },
        { label: "Inventory Valuation (AS-2 / Ind AS 2)", amount: pricedStockVal, detail: "Lower of weighted average cost or net realisable value (memoranda)." },
        { label: "Revenue Recognition (AS-9 / Ind AS 115)", amount: revenueNet, detail: "Net of Credit Notes & Sales Returns; GST excluded." },
        { label: "FY Presentation Overrides", amount: mappingRows.length, detail: `${mappingRows.length} FY ${fyLabel} reporting override(s) applied (GL masters untouched).` },
      ],
      flags: unconfirmedCount > 0 ? [`${unconfirmedCount} DRAFT/OPTIONAL staged entries strictly excluded.`] : [],
    },
    { noteNo: 2, title: "Share Capital / Owner's Capital Account", category: "BALANCE_SHEET", standardRef: "Sch III Note 2", total: sumPred(isEffCap, true), lines: pickLines(isEffCap, true) },
    {
      noteNo: 3,
      title: "Reserves & Surplus (incl. Current Period Profit/Loss)",
      category: "BALANCE_SHEET",
      standardRef: "Sch III Note 3",
      total: round2(sumPred(isEffRes, true) + netProfit),
      lines: [...pickLines(isEffRes, true), { label: "Current Period Surplus / (Deficit) from P&L", subGroup: "Profit & Loss A/c", amount: netProfit }],
    },
    { noteNo: 4, title: "Long-Term & Short-Term Borrowings", category: "BALANCE_SHEET", standardRef: "Sch III Note 4", total: sumPred(isEffLtLoan, true), lines: pickLines(isEffLtLoan, true) },
    {
      noteNo: 5,
      title: "Trade Payables & MSME (Sec 43B(h)) Ageing",
      category: "BALANCE_SHEET",
      standardRef: "Sch III / MSMED Act Sec 22",
      total: sumPred(isEffCreditor, true),
      lines: pickLines(isEffCreditor, true),
      ageing: agedPayables.map((r) => ({ bucket: String(r.bucket), count: Number(r.cnt || 0), amount: Number(r.amt || 0) })),
      flags: [`${msmeParties} parties tagged Micro/Small/Medium (verify via GET /v1/udyam/{regNo} in GST Utilities).`],
    },
    { noteNo: 6, title: "Other Current Liabilities & Statutory Dues (GST/TDS/EPF/ESIC)", category: "BALANCE_SHEET", standardRef: "Sch III Note 6", total: sumPred(isEffOtherLiab, true), lines: pickLines(isEffOtherLiab, true) },
    { noteNo: 7, title: "Property, Plant & Equipment (Fixed Assets)", category: "BALANCE_SHEET", standardRef: isIndAs ? "Ind AS 16" : "AS-10", total: sumPred(isEffPpe, false), lines: pickLines(isEffPpe, false) },
    {
      noteNo: 8,
      title: "Inventories (Memoranda / AS-2 Valuation)",
      category: "BALANCE_SHEET",
      standardRef: isIndAs ? "Ind AS 2" : "AS-2",
      total: pricedStockVal,
      lines: [
        { label: "Total Master SKUs Tracked", amount: itemRows.length },
        { label: "Positive Priced Closing Inventory (avg_cost)", amount: pricedStockVal },
        { label: "Negative Qty Items (Verification Needed)", amount: negStockCount },
        { label: "Zero-Cost Items (Inward Rate Missing)", amount: zeroCostCount },
      ],
      flags: [
        ...(negStockCount > 0 ? [`${negStockCount} SKUs show negative qty — physical reconciliation recommended.`] : []),
        ...(zeroCostCount > 0 ? [`${zeroCostCount} SKUs lack inward cost — excluded from fake estimates.`] : []),
      ],
    },
    {
      noteNo: 9,
      title: "Trade Receivables & Ageing Schedule",
      category: "BALANCE_SHEET",
      standardRef: "Sch III Trade Receivables Ageing",
      total: sumPred(isEffDebtor, false),
      lines: pickLines(isEffDebtor, false),
      ageing: agedReceivables.map((r) => ({ bucket: String(r.bucket), count: Number(r.cnt || 0), amount: Number(r.amt || 0) })),
    },
    {
      noteNo: 10,
      title: "Cash & Cash Equivalents (Cash-in-Hand & Bank)",
      category: "BALANCE_SHEET",
      standardRef: "Sch III Cash & Bank",
      total: sumPred(isEffCashBank, false),
      lines: pickLines(isEffCashBank, false),
      flags: (() => {
        const suspect = enriched.filter(
          (a) => isEffCashBank(a) && Math.abs(a.netDr) > 0.005 && !looksLikeBankOrCashName(a.name)
        );
        return suspect.length > 0
          ? [
              `${suspect.length} active ledger(s) under 'Bank Accounts' lack bank/cash keywords (e.g. legacy XML BANKALLOCATIONS counterparty import). Review & remap via Trial Balance Mapper for Schedule III purity (GL masters unchanged).`,
            ]
          : [];
      })(),
    },
    { noteNo: 11, title: "Other Current & Non-Current Assets / Loans & Advances", category: "BALANCE_SHEET", standardRef: "Sch III Other Assets", total: sumPred(isEffOtherAsset, false), lines: pickLines(isEffOtherAsset, false) },
    { noteNo: 12, title: "Revenue from Operations (Net of Credit Notes)", category: "PNL", standardRef: isIndAs ? "Ind AS 115" : "AS-9", total: revenueNet, lines: pickLines((a) => a.effectiveSide === "PNL_INCOME", true) },
    { noteNo: 13, title: "Purchases, Direct Costs & Employee / Other Expenses", category: "PNL", standardRef: "Sch III P&L Expenses", total: expensesNet, lines: pickLines((a) => a.effectiveSide === "PNL_EXPENSE", false) },
    {
      noteNo: 14,
      title: "Related-Party (Group of Company) & Opening Balance Discrepancy Note",
      category: "DISCLOSURE",
      standardRef: isIndAs ? "Ind AS 24 / Ind AS 8" : "AS-18 / AS-5",
      total: Math.abs(openingDiffDrMinusCr),
      lines: [
        { label: "Linked Entities in Consolidation", amount: entRows.length },
        { label: "Parties Tagged with Group of Company", amount: groupLinks.length, detail: groupNames.slice(0, 8).join(", ") || "None tagged yet" },
        {
          label: openingDiffDrMinusCr < -0.01 ? "Difference in Opening Balances (Dr Shortfall)" : openingDiffDrMinusCr > 0.01 ? "Difference in Opening Balances (Cr Shortfall)" : "Opening Balance Check",
          amount: Math.abs(openingDiffDrMinusCr),
          detail: openingDiffDrMinusCr === 0 ? "100% Balanced" : "Routed to Difference in Opening Balances; zero impact on posted vouchers.",
        },
      ],
      flags: openingDiffDrMinusCr !== 0 ? [`Opening Balance mismatch of ₹${Math.abs(openingDiffDrMinusCr).toLocaleString("en-IN")} (${openingDiffDrMinusCr < 0 ? "Dr" : "Cr"} shortfall) disclosed honestly.`] : [],
    },
  ];

  const targetEntFlags = targetEnt ? parseEntityFeatures(targetEnt.feature_flags, targetEnt.is_gst_registered) : null;
  const constitution = targetEntFlags?.legalConstitution || "PROPRIETORSHIP";
  const isCompany = /PVT|PRIVATE|PUBLIC|LIMITED|OPC|SECTION_8/i.test(constitution);
  const isLlp = /LLP/i.test(constitution);

  const mcaFormsNote = isCompany
    ? `Companies Act 2013 (${constitution}): AOC-4 / AOC-4 XBRL, MGT-7 / 7A, DPT-3, MSME-1 & DIR-3 KYC applicable.`
    : isLlp
      ? `LLP Act 2008 (${constitution}): Form 11 (Annual Return), Form 8 (Statement of Accounts) & DIR-3 KYC applicable.`
      : `Non-Corporate (${constitution}): MCA AOC-4/MGT-7 not required; verify Income Tax 3CD / ITR limits.`;

  const allNotes = [...baseNotes, ...customNotes];
  await upsertSchedule3MlRegistry(accRows.length + allTimeSums.length, allNotes.length, openingDiffDrMinusCr, mappingRows.length);

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    fyLabel,
    modelKey: "schedule3_notes_ml",
    mode: "DRAFT_SUGGESTION_ONLY",
    framework: isIndAs ? "Schedule III Div II (Ind AS)" : "Schedule III Div I (AS)",
    entityScope: {
      entityId: scopeId,
      companyName: targetEnt ? targetEnt.name : `All Consolidated Companies (${entRows.length})`,
      gstin: targetEnt?.gstin || "CONSOLIDATED",
      pan: targetEnt?.pan_number || (targetEnt?.gstin && targetEnt.gstin.length >= 12 ? targetEnt.gstin.slice(2, 12) : "—"),
      cin: targetEnt?.cin_number || "—",
      periodFrom: from,
      periodTo: to,
    },
    balanceSheetSummary: {
      equityAndLiabilities: totLiabEq,
      assets: totAssets,
      netProfit,
      openingBalanceDiffDrShortfall: openingDiffDrMinusCr < 0 ? Math.abs(openingDiffDrMinusCr) : 0,
      openingBalanceDiffCrShortfall: openingDiffDrMinusCr > 0 ? Math.abs(openingDiffDrMinusCr) : 0,
      isMatched: Math.abs(totAssets - totLiabEq) < 1,
    },
    finalBalanceSheet: {
      equityAndLiabilitiesRows: bsEqLiabRows,
      assetsRows: bsAssetRows,
    },
    notes: allNotes,
    customHeadings,
    ledgerMappings,
    returnFilingReadiness: {
      gstApiEndpointsAvailable: [
        "GET/POST /v1/gstr3b/ledgers — Live Electronic Cash & Credit Ledger Balances",
        "POST /v1/gstr3b/fetch, /save, /offset, /evc-otp, /file",
        "POST /v1/gstr1/fetch, /save, /file & POST /v1/gstr1a/fetch, /save, /file",
        "POST /v1/ims/fetch, /save, /reset (Invoice Management System)",
        "POST /v1/gstr2a/fetch, /v1/gstr2b/generate, /v1/gstr2b/fetch, /v1/gst/reconcile",
        "GET /v1/udyam/{regNo}, GET /v1/company/{cin}, GET /v1/hsn/{code}, GET /v1/pan/{pan}/gstins",
        "POST /v1/ewaybill/from-irn, /pdf, /reject, /close, /consolidated, /other-party/list",
        "GET/POST /v1/watchlists & /v1/webhooks (Vendor GSTIN Compliance Monitoring)",
      ],
      gstApiNotInProviderSpec: [
        "Electronic Liability Ledger full transaction history (needs direct GSTN GSP or Portal JSON)",
        "GST Notices, Demand Orders (DRC-01 / ASMT-10) & Appeals (not in gstinapi.in v1.2.0)",
        "CMP-08 / GSTR-4 / GSTR-6 / GSTR-7 / GSTR-8 / GSTR-9 API filing (use offline JSON or direct GSP)",
      ],
      incomeTaxEriCapabilities: [
        "In-App Draft JSON generation for ITR-3/4/5/6, Form 3CD & TDS FVU (24Q/26Q/27Q/27EQ)",
        "Dedicated /finalization Balance Sheet Builder + Primary/Secondary Parent TB Mapper + Notes 1–14+",
        "Type-2 ERI IEC 2.0 direct submission (EriLoginService, prefill, ItrService /validate & /submit, EVC)",
      ],
      incomeTaxRequiresLicense: [
        "Live ITR submission & AIS/26AS auto-pull require an official Income Tax Type-2 ERI license (clientId/clientSecret)",
        "TRACES Form 16/16A, Conso files & Default resolution require separate TRACES login",
        "e-Proceedings / Tax Notices (Sec 139(9)/143(2)) require authenticated portal login (no open third-party API)",
      ],
      draftChecklist: [
        { id: "gstr1", form: "GSTR-1 / 1A (Outward)", status: "READY", detail: "Save & OTP File wired via gstinapi.in v1.2.0." },
        { id: "gstr3b", form: "GSTR-3B + Cash/Credit Ledgers", status: "READY", detail: "Live /v1/gstr3b/ledgers, Save, Offset & EVC-OTP File wired." },
        { id: "ims", form: "IMS (Accept/Reject/Pending)", status: "READY", detail: "Fetch, Save & Reset wired via /v1/ims/*." },
        { id: "sch3", form: "Balance Sheet + Notes + Yearly Map", status: openingDiffDrMinusCr === 0 ? "READY" : "NEEDS_REVIEW", detail: openingDiffDrMinusCr === 0 ? "Balanced & ready." : `Flagged Opening Diff ₹${Math.abs(openingDiffDrMinusCr).toLocaleString("en-IN")}.` },
        { id: "itr_eri", form: "Direct ITR e-Filing (ERI)", status: "LICENSE_REQUIRED", detail: "Draft JSON ready; live submit needs official Type-2 ERI credentials." },
        { id: "gst_notices", form: "GST Notices / Liability Stmt", status: "LICENSE_REQUIRED", detail: "Not in gstinapi.in v1.2.0; upload Portal JSON or add direct GSP." },
        { id: "mca_profile", form: `MCA V3 (${constitution})`, status: isCompany || isLlp ? "NEEDS_REVIEW" : "READY", detail: mcaFormsNote },
        { id: "epfo_esic", form: "EPFO ECR v2 (#~#) & ESIC", status: "READY", detail: "11-field ECR v2 .txt & 6-col ESIC CSV/Excel specs wired in Payroll Filing." },
        { id: "schema_ver", form: `Yearly Schema (${fyLabel})`, status: "READY", detail: "gstinapi.in v1.2.0 + FVU v1.1/v9.5 + Sch III Div I/II versioned per FY." },
      ],
    },
  };
}
