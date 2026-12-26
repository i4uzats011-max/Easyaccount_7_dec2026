import "server-only";
import fs from "node:fs";
import path from "node:path";
import { and, eq, or, sql } from "drizzle-orm";
import {
  chartOfAccounts,
  db,
  entities,
  tenantMembers,
  tenants,
  vouchers,
} from "@/db";
import {
  ensureErpSchemaReady,
  ensureFeatureLedgers,
  seedEntityDefaults,
} from "@/lib/accounting";
import {
  ABC_HOLDING_PROFILE,
  ABC_MACHINERY_AND_TRADING_ACCOUNTS,
  deriveCompanyCodeFromNameOrFile,
  type AbcSubsidiaryBlueprint,
} from "@/lib/abc-blueprint-catalog";
import {
  DEFAULT_ENTITY_FEATURE_FLAGS,
  DEFAULT_PRIMARY_CURRENCY,
  type EntityFeatureFlags,
} from "@/lib/features";
import { runCentralModelRetraining } from "@/lib/ml-orchestrator";
import { runClosedLoopExecutorAndVerifier } from "@/lib/multi-erp-knowledge";
import { parseTallyXmlModel, type TallyParsedSummary } from "@/lib/tally-xml-importer";

export interface AbcDryRunItemResult {
  blueprint: AbcSubsidiaryBlueprint;
  exists: boolean;
  fileSizeMb: number;
  summary: TallyParsedSummary | null;
  error?: string;
}

export interface AbcDryRunReport {
  scannedAt: string;
  xmlDir: string;
  filesFound: number;
  filesExpected: number;
  totalVouchers: number;
  totalPostedVouchers: number;
  totalStockItems: number;
  totalLedgers: number;
  totalImbalancedVouchers: number;
  totalForexVouchers: number;
  totalImportBoeVouchers: number;
  items: AbcDryRunItemResult[];
}

function buildBlueprintFromDryRunSummary(
  xmlFile: string,
  summary: TallyParsedSummary,
  usedCodes: Set<string>
): AbcSubsidiaryBlueprint {
  const cleanName = summary.companyName || xmlFile.replace(/\.xml$/i, "");
  const code = deriveCompanyCodeFromNameOrFile(cleanName, xmlFile, usedCodes);
  const isVoucherOnly = summary.synthesizedMasters && summary.accountGroupsCount <= summary.ledgersCount;
  const hasImports = summary.importBoeVouchersCount > 0 || summary.forexVouchersCount > 0;
  const hasMfgOrStock =
    (summary.voucherTypeBreakdown["Stock Journal"] ?? 0) > 0 ||
    (summary.voucherTypeBreakdown["Physical Stock"] ?? 0) > 0 ||
    (summary.voucherTypeBreakdown["Manufacturing Journal"] ?? 0) > 0;

  return {
    code,
    xmlFile,
    name: cleanName,
    shortName: cleanName.split(/[-\s]+/).slice(0, 2).join(" "),
    gstin: summary.companyGstin || "",
    pan: summary.companyPan || "",
    stateCode: summary.companyStateCode || "07",
    xmlMode: isVoucherOnly ? "VOUCHER_ONLY_AUTO_SYNTHESIS" : "FULL_MASTERS_AND_VOUCHERS",
    businessFocus: hasImports ? "Trading & Overseas Import/Export" : "Trading & Distribution",
    tradingAndMachineryProfile: hasMfgOrStock
      ? "Trading + Stock/Machinery Ops + Plant & Machinery 15% WDV"
      : "Trading + Plant & Machinery 15% WDV",
    expectedVouchers: summary.vouchersTotalCount,
    expectedItems: summary.stockItemsCount,
    expectedLedgers: summary.ledgersCount,
    dateRangeHint:
      summary.dateRange.minDate && summary.dateRange.maxDate
        ? `${summary.dateRange.minDate} → ${summary.dateRange.maxDate}`
        : "2026-04-01 → 2027-03-31",
    enableModules: {
      gst: Boolean(summary.companyGstin) || true,
      tds: true,
      inventory: true,
      importExport: hasImports || true,
      manufacturing: hasMfgOrStock,
      costingTracking: true,
      indAsStandards: true,
    },
  };
}

export async function inspectAbcXmlDirectory(
  xmlDir = path.join(/*turbopackIgnore: true*/ process.cwd(), "xml")
): Promise<AbcDryRunReport> {
  if (!fs.existsSync(/*turbopackIgnore: true*/ xmlDir)) {
    return {
      scannedAt: new Date().toISOString(),
      xmlDir,
      filesFound: 0,
      filesExpected: 0,
      totalVouchers: 0,
      totalPostedVouchers: 0,
      totalStockItems: 0,
      totalLedgers: 0,
      totalImbalancedVouchers: 0,
      totalForexVouchers: 0,
      totalImportBoeVouchers: 0,
      items: [],
    };
  }

  const xmlFiles = fs
    .readdirSync(xmlDir)
    .filter((f) => f.toLowerCase().endsWith(".xml"))
    .sort((a, b) => a.localeCompare(b));

  const items: AbcDryRunItemResult[] = [];
  const usedCodes = new Set<string>(["ABC00"]);

  for (const xmlFile of xmlFiles) {
    const fp = path.join(/*turbopackIgnore: true*/ xmlDir, xmlFile);
    const sizeMb = Number((fs.statSync(/*turbopackIgnore: true*/ fp).size / (1024 * 1024)).toFixed(2));
    try {
      const summary = await parseTallyXmlModel(fp, {
        dryRun: true,
        autoSynthesizeMissingMasters: true,
      });
      const blueprint = buildBlueprintFromDryRunSummary(xmlFile, summary, usedCodes);
      items.push({
        blueprint,
        exists: true,
        fileSizeMb: sizeMb,
        summary,
      });
    } catch (err) {
      const code = deriveCompanyCodeFromNameOrFile(xmlFile, xmlFile, usedCodes);
      items.push({
        blueprint: {
          code,
          xmlFile,
          name: xmlFile.replace(/\.xml$/i, ""),
          shortName: xmlFile.replace(/\.xml$/i, ""),
          gstin: "",
          pan: "",
          stateCode: "07",
          xmlMode: "FULL_MASTERS_AND_VOUCHERS",
          businessFocus: "Pending XML Repair",
          tradingAndMachineryProfile: "Trading + Plant & Machinery 15% WDV",
          expectedVouchers: 0,
          expectedItems: 0,
          expectedLedgers: 0,
          dateRangeHint: "",
          enableModules: {
            gst: true,
            tds: true,
            inventory: true,
            importExport: true,
            manufacturing: false,
            costingTracking: true,
            indAsStandards: true,
          },
        },
        exists: true,
        fileSizeMb: sizeMb,
        summary: null,
        error: err instanceof Error ? err.message : "XML parse error",
      });
    }
  }

  return {
    scannedAt: new Date().toISOString(),
    xmlDir,
    filesFound: items.length,
    filesExpected: xmlFiles.length,
    totalVouchers: items.reduce((s, i) => s + (i.summary?.vouchersTotalCount ?? 0), 0),
    totalPostedVouchers: items.reduce((s, i) => s + (i.summary?.vouchersPostedCount ?? 0), 0),
    totalStockItems: items.reduce((s, i) => s + (i.summary?.stockItemsCount ?? 0), 0),
    totalLedgers: items.reduce((s, i) => s + (i.summary?.ledgersCount ?? 0), 0),
    totalImbalancedVouchers: items.reduce((s, i) => s + (i.summary?.imbalancedVouchersCount ?? 0), 0),
    totalForexVouchers: items.reduce((s, i) => s + (i.summary?.forexVouchersCount ?? 0), 0),
    totalImportBoeVouchers: items.reduce((s, i) => s + (i.summary?.importBoeVouchersCount ?? 0), 0),
    items,
  };
}

async function resolveOwnerAccount(ownerEmail?: string): Promise<{ id: string; email: string }> {
  const emailNorm = (ownerEmail || process.env.ABC_OWNER_EMAIL || "").trim().toLowerCase();
  if (emailNorm) {
    const res = await db.execute(
      sql`SELECT id, email FROM neon_auth."user" WHERE lower(email) = ${emailNorm} LIMIT 1`
    );
    const row = res.rows?.[0] as { id?: string; email?: string } | undefined;
    if (row?.id && row?.email) {
      return { id: String(row.id), email: String(row.email).toLowerCase() };
    }
  }
  const fallbackRes = await db.execute(
    sql`SELECT id, email FROM neon_auth."user" ORDER BY "createdAt" DESC LIMIT 1`
  );
  const fb = fallbackRes.rows?.[0] as { id?: string; email?: string } | undefined;
  if (!fb?.id) {
    throw new Error("No user found in neon_auth.user to own ABC Holding tenant");
  }
  return { id: String(fb.id), email: String(fb.email || emailNorm).toLowerCase() };
}

async function ensureMachineryAndTradingLedgers(tenantId: string, entityId: string) {
  const existing = await db
    .select({ gl_code: chartOfAccounts.gl_code, name: chartOfAccounts.name })
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, entityId)));
  const existingCodes = new Set(existing.map((e) => e.gl_code));
  const existingNames = new Set(existing.map((e) => e.name.trim().toLowerCase()));

  const missing = ABC_MACHINERY_AND_TRADING_ACCOUNTS.filter(
    (acc) => !existingCodes.has(acc.gl_code) && !existingNames.has(acc.name.toLowerCase())
  );
  if (missing.length === 0) return 0;

  await db.insert(chartOfAccounts).values(
    missing.map((acc) => ({
      tenant_id: tenantId,
      entity_id: entityId,
      gl_code: acc.gl_code,
      name: acc.name,
      account_group: acc.account_group,
      sub_group: acc.sub_group,
      parent_group_name: acc.parent_group_name,
      opening_balance: "0.00",
    }))
  );
  return missing.length;
}

async function ensurePairedInterCompanyLedgers(
  tenantId: string,
  holdingEntityId: string,
  holdingName: string,
  subEntityId: string,
  subName: string,
  subCode: string
) {
  const pair = [
    {
      ownerId: subEntityId,
      glCode: "190100",
      name: `Inter-Co Current A/c - ${holdingName}`,
    },
    {
      ownerId: holdingEntityId,
      glCode: `1901${subCode.slice(0, 3).toUpperCase()}`,
      name: `Inter-Co Current A/c - ${subName}`,
    },
  ];

  for (const item of pair) {
    const found = await db
      .select({ id: chartOfAccounts.id })
      .from(chartOfAccounts)
      .where(
        and(
          eq(chartOfAccounts.tenant_id, tenantId),
          eq(chartOfAccounts.entity_id, item.ownerId),
          or(eq(chartOfAccounts.name, item.name), eq(chartOfAccounts.gl_code, item.glCode))
        )
      )
      .limit(1);
    if (found.length === 0) {
      await db.insert(chartOfAccounts).values({
        tenant_id: tenantId,
        entity_id: item.ownerId,
        gl_code: item.glCode,
        name: item.name,
        account_group: "ASSET",
        sub_group: "Inter-Company / Branch Current",
        parent_group_name: "Inter-Company",
        opening_balance: "0.00",
      });
    }
  }
}

export async function getAbcLiveStatus(ownerEmail = "") {
  await ensureErpSchemaReady();
  const existingTenants = await db
    .select()
    .from(tenants)
    .where(and(eq(tenants.code, ABC_HOLDING_PROFILE.tenantCode), eq(tenants.relationship_role, "PARENT_HOLDING")))
    .limit(1);
  const abcTenant =
    existingTenants[0] ??
    (
      await db
        .select()
        .from(tenants)
        .where(eq(tenants.name, ABC_HOLDING_PROFILE.tenantName))
        .limit(1)
    )[0] ??
    null;

  if (!abcTenant) {
    return {
      provisioned: false,
      ownerEmail,
      tenant: null,
      holdingEntity: null,
      subsidiaries: [],
    };
  }

  const entRows = await db.select().from(entities).where(eq(entities.tenant_id, abcTenant.id));
  const vCountsRes = await db
    .select({
      entityId: vouchers.entity_id,
      cnt: sql<number>`count(*)::int`,
    })
    .from(vouchers)
    .where(eq(vouchers.tenant_id, abcTenant.id))
    .groupBy(vouchers.entity_id);
  const countMap = new Map(vCountsRes.map((r) => [r.entityId, Number(r.cnt || 0)]));

  const holdingEntity =
    entRows.find((e) => e.entity_role === "PARENT_HOLDING" || e.company_code === ABC_HOLDING_PROFILE.entityCode) ??
    null;
  const subsidiaries = entRows
    .filter((e) => e.id !== holdingEntity?.id)
    .map((e) => ({
      id: e.id,
      code: e.company_code,
      name: e.name,
      entityRole: e.entity_role,
      gstin: e.gstin,
      pan: e.pan_number,
      voucherCount: countMap.get(e.id) ?? 0,
    }));

  return {
    provisioned: true,
    ownerEmail,
    tenant: abcTenant,
    holdingEntity,
    subsidiaries,
  };
}

function resolveFastBlueprintsFromCacheOrDisk(xmlDir: string): AbcSubsidiaryBlueprint[] | null {
  const cachedPath = path.join(/*turbopackIgnore: true*/ xmlDir, "_abc_dry_run_report.json");
  if (!fs.existsSync(/*turbopackIgnore: true*/ cachedPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(/*turbopackIgnore: true*/ cachedPath, "utf8")) as AbcDryRunReport;
    if (Array.isArray(parsed.items) && parsed.items.length > 0) {
      return parsed.items.map((i) => i.blueprint);
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Provisions ONLY the ABC Main Holding Tenant, ABC Root Entity, and discovered Subsidiary Entities
 * (with Trading, Machinery, and Inter-Company Current Accounts) — zero bulk XML rows imported yet.
 */
export async function provisionAbcStructureOnly(opts?: {
  ownerEmail?: string;
  userId?: string;
  xmlDir?: string;
  blueprints?: AbcSubsidiaryBlueprint[];
}) {
  await ensureErpSchemaReady();
  const xmlDir = opts?.xmlDir || path.join(/*turbopackIgnore: true*/ process.cwd(), "xml");
  const owner = opts?.userId
    ? { id: opts.userId, email: (opts.ownerEmail || "").toLowerCase() }
    : await resolveOwnerAccount(opts?.ownerEmail);

  const blueprints =
    opts?.blueprints ??
    resolveFastBlueprintsFromCacheOrDisk(xmlDir) ??
    (await inspectAbcXmlDirectory(xmlDir)).items.map((item) => item.blueprint);

  let [abcTenant] = await db
    .select()
    .from(tenants)
    .where(and(eq(tenants.name, ABC_HOLDING_PROFILE.tenantName), eq(tenants.relationship_role, "PARENT_HOLDING")))
    .limit(1);

  if (!abcTenant) {
    [abcTenant] = await db
      .insert(tenants)
      .values({
        owner_user_id: owner.id,
        name: ABC_HOLDING_PROFILE.tenantName,
        code: ABC_HOLDING_PROFILE.tenantCode,
        pan: "",
        relationship_role: "PARENT_HOLDING",
        base_currency: "INR",
        fiscal_year: "FY 2026-27",
        books_beginning_from: ABC_HOLDING_PROFILE.booksBeginningFrom,
        financial_year_start: ABC_HOLDING_PROFILE.financialYearStart,
        financial_year_end: ABC_HOLDING_PROFILE.financialYearEnd,
      })
      .returning();

    await db.insert(tenantMembers).values({
      tenant_id: abcTenant.id,
      user_id: owner.id,
      user_email: owner.email,
      role: "MASTER_ADMIN",
      can_create_voucher: true,
      can_post_voucher: true,
      can_delete_voucher: true,
      can_view_consolidated: true,
    });
  }

  const existingEntities = await db
    .select()
    .from(entities)
    .where(eq(entities.tenant_id, abcTenant.id));

  let holdingEntity =
    existingEntities.find(
      (e) => e.company_code === ABC_HOLDING_PROFILE.entityCode || e.entity_role === "PARENT_HOLDING"
    ) ?? null;

  if (!holdingEntity) {
    const holdingFlags: Partial<EntityFeatureFlags> = {
      ...DEFAULT_ENTITY_FEATURE_FLAGS,
      legalConstitution: ABC_HOLDING_PROFILE.legalConstitution,
      editLog: true,
      gst: true,
      tds: true,
      inventory: true,
      manufacturing: true,
      bom: true,
      costingTracking: true,
      importExport: true,
      indAsStandards: true,
      accountingStandardMode: "IND_AS_IFRS" as const,
      legalName: ABC_HOLDING_PROFILE.legalName,
      primaryCurrency: DEFAULT_PRIMARY_CURRENCY,
    };
    [holdingEntity] = await db
      .insert(entities)
      .values({
        tenant_id: abcTenant.id,
        parent_entity_id: null,
        entity_role: "PARENT_HOLDING",
        relationship_note: "Main Group Holding Entity",
        company_code: ABC_HOLDING_PROFILE.entityCode,
        name: ABC_HOLDING_PROFILE.entityName,
        pan_number: "",
        branch_name: ABC_HOLDING_PROFILE.branchName,
        is_gst_registered: true,
        state_code: ABC_HOLDING_PROFILE.stateCode,
        books_beginning_from: ABC_HOLDING_PROFILE.booksBeginningFrom,
        financial_year_start: ABC_HOLDING_PROFILE.financialYearStart,
        financial_year_end: ABC_HOLDING_PROFILE.financialYearEnd,
        feature_flags: JSON.stringify(holdingFlags),
      })
      .returning();

    await seedEntityDefaults(abcTenant.id, holdingEntity.id, ABC_HOLDING_PROFILE.entityCode, {
      isGstRegistered: true,
      enableTds: true,
      enableManufacturing: true,
      enableIncomeTax: true,
    });
    await ensureFeatureLedgers(abcTenant.id, holdingEntity.id, holdingFlags);
    await ensureMachineryAndTradingLedgers(abcTenant.id, holdingEntity.id);
  }

  const subsidiaryEntities: Array<{ blueprint: AbcSubsidiaryBlueprint; entity: typeof entities.$inferSelect }> = [];

  for (const bp of blueprints) {
    let sub =
      existingEntities.find((e) => e.company_code === bp.code || e.name.toLowerCase() === bp.name.toLowerCase()) ??
      null;

    if (!sub) {
      const subFlags: Partial<EntityFeatureFlags> = {
        ...DEFAULT_ENTITY_FEATURE_FLAGS,
        legalConstitution: "PROPRIETORSHIP" as const,
        editLog: true,
        gst: bp.enableModules.gst,
        tds: bp.enableModules.tds,
        inventory: bp.enableModules.inventory,
        importExport: bp.enableModules.importExport,
        manufacturing: bp.enableModules.manufacturing,
        bom: bp.enableModules.manufacturing,
        costingTracking: bp.enableModules.costingTracking,
        indAsStandards: bp.enableModules.indAsStandards,
        legalName: bp.name,
        primaryCurrency: DEFAULT_PRIMARY_CURRENCY,
      };
      const startFromHint = bp.dateRangeHint.split("→")[0]?.trim() || "2024-04-01";
      [sub] = await db
        .insert(entities)
        .values({
          tenant_id: abcTenant.id,
          parent_entity_id: holdingEntity.id,
          entity_role: "SUBSIDIARY",
          relationship_note: `Subsidiary of ABC (${bp.xmlFile}) — ${bp.businessFocus}`,
          company_code: bp.code,
          name: bp.name,
          pan_number: bp.pan,
          branch_name: "Head Office",
          is_gst_registered: bp.enableModules.gst,
          gstin: bp.gstin,
          state_code: bp.stateCode,
          books_beginning_from: startFromHint,
          financial_year_start: "2026-04-01",
          financial_year_end: "2027-03-31",
          feature_flags: JSON.stringify(subFlags),
        })
        .returning();

      await seedEntityDefaults(abcTenant.id, sub.id, bp.code, {
        isGstRegistered: bp.enableModules.gst,
        enableTds: bp.enableModules.tds,
        enableManufacturing: bp.enableModules.manufacturing,
        enableIncomeTax: true,
      });
      await ensureFeatureLedgers(abcTenant.id, sub.id, subFlags);
      await ensureMachineryAndTradingLedgers(abcTenant.id, sub.id);
    }

    await ensurePairedInterCompanyLedgers(
      abcTenant.id,
      holdingEntity.id,
      holdingEntity.name,
      sub.id,
      sub.name,
      bp.code
    );
    subsidiaryEntities.push({ blueprint: bp, entity: sub });
  }

  return {
    tenant: abcTenant,
    holdingEntity,
    subsidiaryEntities,
  };
}

export async function exportPyTorchTrainingJsonlForTenant(
  tenantId: string,
  outPath = path.join(/*turbopackIgnore: true*/ process.cwd(), "ml/invoice_pytorch/data/abc_subsidiaries_invoices.jsonl")
): Promise<{ outPath: string; sampleCount: number }> {
  const res = await db.execute(sql`
    SELECT
      v.voucher_number,
      v.posting_date,
      v.party_name,
      v.party_gstin,
      v.taxable_amount::text,
      v.total_amount::text,
      v.voucher_type,
      COALESCE(STRING_AGG(DISTINCT vil.item_name || ' ' || vil.hsn_code || ' ' || vil.qty::text || ' ' || vil.unit_code || ' ' || vil.rate::text, ' | '), '') AS items_str
    FROM vouchers v
    LEFT JOIN voucher_inventory_lines vil ON vil.voucher_id = v.id
    WHERE v.tenant_id = ${tenantId}::uuid
      AND v.status = 'POSTED'
      AND v.voucher_type IN ('PURCHASE', 'SALES')
    GROUP BY v.id, v.voucher_number, v.posting_date, v.party_name, v.party_gstin, v.taxable_amount, v.total_amount, v.voucher_type
    ORDER BY v.posting_date DESC
    LIMIT 600
  `);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const lines: string[] = [];

  for (const r of (res.rows ?? []) as Array<Record<string, unknown>>) {
    const tokens: string[] = [];
    const bboxes: number[][] = [];
    const tags: string[] = [];

    const pushTok = (tok: string, tag: string, rowIdx: number, colIdx: number) => {
      const clean = tok.trim();
      if (!clean) return;
      const x0 = Math.min(0.92, 0.05 + colIdx * 0.14);
      const y0 = Math.min(0.92, 0.08 + rowIdx * 0.09);
      tokens.push(clean);
      bboxes.push([Number(x0.toFixed(3)), Number(y0.toFixed(3)), Number((x0 + 0.11).toFixed(3)), Number((y0 + 0.05).toFixed(3))]);
      tags.push(tag);
    };

    pushTok("TAX", "O", 0, 0);
    pushTok("INVOICE", "O", 0, 1);
    const partyWords = String(r.party_name || "SUPPLIER").split(/\s+/).slice(0, 4);
    partyWords.forEach((w, idx) => pushTok(w, idx === 0 ? "B-PARTY_NAME" : "I-PARTY_NAME", 1, idx));
    if (r.party_gstin) pushTok(String(r.party_gstin), "B-GSTIN", 2, 0);
    if (r.voucher_number) pushTok(String(r.voucher_number), "B-INV_NO", 2, 1);
    if (r.posting_date) pushTok(String(r.posting_date), "B-INV_DATE", 2, 2);

    const itemsStr = String(r.items_str || "").trim();
    if (itemsStr) {
      const firstSeg = itemsStr.split("|")[0]?.trim().split(/\s+/) ?? [];
      firstSeg.slice(0, 6).forEach((tok, idx) => {
        const tag = /^\d{4,8}$/.test(tok)
          ? "B-HSN"
          : /^(PCS|KGS|NOS|BOX|SET|MTR|DOZ)$/i.test(tok)
            ? "B-UNIT"
            : idx === 0
              ? "B-ITEM_DESC"
              : "I-ITEM_DESC";
        pushTok(tok, tag, 3, idx);
      });
    }

    pushTok(String(r.taxable_amount || "0"), "B-TAXABLE", 4, 0);
    pushTok(String(r.total_amount || "0"), "B-TOTAL", 4, 1);

    lines.push(
      JSON.stringify({
        tokens,
        bboxes,
        tags,
        format: "TALLY_BOXED",
      })
    );
  }

  fs.writeFileSync(outPath, lines.join("\n") + (lines.length ? "\n" : ""), "utf8");
  return { outPath, sampleCount: lines.length };
}

async function retryTransientDb<T>(label: string, fn: () => Promise<T>, maxAttempts = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const msg = String((err as Error)?.message || err || "");
      const code = String((err as { code?: string; cause?: { code?: string } })?.code || (err as { cause?: { code?: string } })?.cause?.code || "");
      const isTransient = /ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|EPIPE|57P01|Connection terminated/i.test(`${code} ${msg}`);
      if (!isTransient || attempt >= maxAttempts) throw err;
      const delayMs = attempt * 1500;
      console.warn(`[ABC Group ${label}] Transient DB error (${code || msg.slice(0, 60)}), retrying ${attempt}/${maxAttempts - 1}...`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

/**
 * Full Live Execution Pipeline (ONLY invoked after user approves structure & clicks/runs execute):
 */
export async function executeAbcGroupLiveImportAndTrain(opts?: {
  ownerEmail?: string;
  userId?: string;
  xmlDir?: string;
  replaceExisting?: boolean;
  includeOllamaReview?: boolean;
  startFromCode?: string;
  skipXmlImport?: boolean;
}) {
  const xmlDir = opts?.xmlDir || path.join(/*turbopackIgnore: true*/ process.cwd(), "xml");
  const cachedOrDryBlueprints =
    resolveFastBlueprintsFromCacheOrDisk(xmlDir) ??
    (await inspectAbcXmlDirectory(xmlDir)).items.map((i) => i.blueprint);
  const provisioned = await retryTransientDb("provision", () =>
    provisionAbcStructureOnly({
      ownerEmail: opts?.ownerEmail,
      userId: opts?.userId,
      xmlDir,
      blueprints: cachedOrDryBlueprints,
    })
  );

  const importResults: Array<{
    code: string;
    name: string;
    xmlFile: string;
    summary?: TallyParsedSummary;
    skipped?: boolean;
    error?: string;
  }> = [];

  const startFrom = (opts?.startFromCode || "").trim().toUpperCase();
  let startReached = !startFrom;

  for (let idx = 0; idx < provisioned.subsidiaryEntities.length; idx++) {
    const { blueprint, entity } = provisioned.subsidiaryEntities[idx];
    if (opts?.skipXmlImport) {
      importResults.push({
        code: blueprint.code,
        name: blueprint.name,
        xmlFile: blueprint.xmlFile,
        skipped: true,
      });
      continue;
    }
    if (!startReached) {
      if (blueprint.code.toUpperCase() === startFrom) {
        startReached = true;
      } else {
        importResults.push({
          code: blueprint.code,
          name: blueprint.name,
          xmlFile: blueprint.xmlFile,
          skipped: true,
        });
        continue;
      }
    }
    const fp = path.join(/*turbopackIgnore: true*/ xmlDir, blueprint.xmlFile);
    if (!fs.existsSync(/*turbopackIgnore: true*/ fp)) {
      importResults.push({
        code: blueprint.code,
        name: blueprint.name,
        xmlFile: blueprint.xmlFile,
        error: `File not found: ${fp}`,
      });
      continue;
    }

    const tStart = Date.now();
    console.log(
      `[ABC Import ${idx + 1}/${provisioned.subsidiaryEntities.length}] Starting ${blueprint.xmlFile} -> ${entity.name} (${blueprint.code})...`
    );
    const summary = await parseTallyXmlModel(fp, {
      dryRun: false,
      tenantId: provisioned.tenant.id,
      entityId: entity.id,
      createdBy: opts?.ownerEmail || "abc-group-setup",
      replaceExisting: Boolean(opts?.replaceExisting),
      autoSynthesizeMissingMasters: true,
    });
    console.log(
      `[ABC Import ${idx + 1}/${provisioned.subsidiaryEntities.length}] Done ${entity.name}: ${summary.vouchersTotalCount} vouchers, ${summary.stockItemsCount} items, ${summary.ledgersCount} ledgers in ${((Date.now() - tStart) / 1000).toFixed(1)}s`
    );
    if (opts?.replaceExisting) {
      await ensureMachineryAndTradingLedgers(provisioned.tenant.id, entity.id);
      await ensurePairedInterCompanyLedgers(
        provisioned.tenant.id,
        provisioned.holdingEntity.id,
        provisioned.holdingEntity.name,
        entity.id,
        entity.name,
        blueprint.code
      );
    }
    importResults.push({
      code: blueprint.code,
      name: blueprint.name,
      xmlFile: blueprint.xmlFile,
      summary,
    });
  }

  const mlRetrain = await retryTransientDb("mlRetrain", () =>
    runCentralModelRetraining("abc_group_subsidiaries_import")
  );
  const dualLoop = await retryTransientDb("dualLoop", () =>
    runClosedLoopExecutorAndVerifier(provisioned.tenant.id, {
      maxIterations: 3,
      includeOllamaReview: Boolean(opts?.includeOllamaReview),
    })
  );
  const pytorchExport = await retryTransientDb("pytorchExport", () =>
    exportPyTorchTrainingJsonlForTenant(provisioned.tenant.id)
  );

  return {
    ok: true,
    tenant: provisioned.tenant,
    holdingEntity: provisioned.holdingEntity,
    importedCount: importResults.filter((r) => !r.error).length,
    importResults,
    mlRetrain: {
      samplesProcessed: mlRetrain.samplesProcessed,
      modelsUpdatedCount: mlRetrain.modelsUpdated.length,
    },
    dualLoop: {
      converged: dualLoop.converged,
      grade: dualLoop.finalReport.model2Verifier.grade,
      ratingPct: dualLoop.finalReport.model2Verifier.overallRatingPct,
    },
    pytorchExport,
  };
}
