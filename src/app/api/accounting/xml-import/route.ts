import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { promisify } from "node:util";
import { NextResponse, connection } from "next/server";
import { and, asc, desc, eq, inArray, ne, or } from "drizzle-orm";
import {
  db,
  entities,
  entityGstRegistrations,
  godowns,
  inventoryItems,
  inventoryMovements,
  voucherInventoryLines,
  vouchers,
  xmlImportJobs,
} from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import {
  detectEntityConstitutionFromPan,
  extractPanFromGstin,
  getGstStateName,
  verifyGstinChecksum,
} from "@/lib/gstin-utils";
import { parseTallyXmlModel } from "@/lib/tally-xml-importer";

const gunzip = promisify(zlib.gunzip);
const ALLOWED_ROLES = new Set([
  "STANDALONE",
  "PARENT_HOLDING",
  "SUBSIDIARY",
  "MAIN_BRANCH",
  "BRANCH",
]);

const UUID_RX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getServerXmlDir(): string {
  return process.env.XML_STORAGE_DIR?.trim() || path.join(/*turbopackIgnore: true*/ process.cwd(), "xml");
}

function getJobsTempDir(): string {
  return path.join(/*turbopackIgnore: true*/ os.tmpdir(), "myaccount-xml-jobs");
}

function deriveCompanyCode(rawName: string): string {
  const letters = rawName.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return (letters.slice(0, 6) || "XMLCO") + String(Math.floor(10 + Math.random() * 89));
}

function sanitizeServerXmlBasename(raw: string): string | null {
  const base = path.basename(raw.trim());
  if (!base || base !== raw.trim()) return null;
  if (!/\.(xml|xml\.gz)$/i.test(base)) return null;
  if (base.includes("..") || base.includes("/") || base.includes("\\")) return null;
  return base;
}

async function listSafeServerXmlFiles(): Promise<Array<{ fileName: string; sizeBytes: number; sizeMb: string }>> {
  const dir = getServerXmlDir();
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const files: Array<{ fileName: string; sizeBytes: number; sizeMb: string }> = [];
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      if (!/\.(xml|xml\.gz)$/i.test(ent.name)) continue;
      const st = await fs.stat(path.join(/*turbopackIgnore: true*/ dir, ent.name)).catch(() => null);
      if (!st) continue;
      files.push({
        fileName: ent.name,
        sizeBytes: st.size,
        sizeMb: (st.size / (1024 * 1024)).toFixed(1),
      });
    }
    return files.sort((a, b) => a.fileName.localeCompare(b.fileName));
  } catch {
    return [];
  }
}

async function executeXmlImportPipeline(params: {
  filePath: string;
  originalFileName: string;
  tenantId: string;
  rawEntityId: string;
  autoCreateEntity: boolean;
  entityRole: string;
  parentEntityIdRaw: string;
  companyNameOverride: string;
  companyCodeOverride: string;
  mergeGodownsToOne: boolean;
  syncProfileFromXml: boolean;
  mergeSimilarItems?: boolean;
  approvedMergeMap?: Record<string, string>;
  createdBy: string;
  jobId?: string;
}) {
  const {
    filePath,
    originalFileName,
    tenantId,
    rawEntityId,
    autoCreateEntity,
    entityRole,
    parentEntityIdRaw,
    companyNameOverride,
    companyCodeOverride,
    mergeGodownsToOne,
    syncProfileFromXml,
    mergeSimilarItems = true,
    approvedMergeMap,
    createdBy,
    jobId,
  } = params;

  const updateJob = async (patch: Partial<typeof xmlImportJobs.$inferInsert>) => {
    if (!jobId) return;
    await db
      .update(xmlImportJobs)
      .set({ ...patch, updated_at: new Date() })
      .where(eq(xmlImportJobs.id, jobId))
      .catch(() => {});
  };

  let effectiveEntityId = rawEntityId === "__AUTO_CREATE__" ? "" : rawEntityId;
  let createdEntity: typeof entities.$inferSelect | null = null;

  await updateJob({
    status: "RUNNING",
    phase: "PHASE_1_MASTERS",
    progress_pct: 5,
    started_at: new Date(),
  });

  if (autoCreateEntity) {
    const probe = await parseTallyXmlModel(filePath, {
      dryRun: true,
      tenantId,
      entityId: "00000000-0000-0000-0000-000000000000",
      createdBy,
    });
    const cleanName =
      companyNameOverride ||
      probe.companyName ||
      originalFileName.replace(/\.(xml|gz)+$/i, "").trim() ||
      "Imported Company";
    const cleanGstin = (probe.companyGstin || "").trim().toUpperCase();
    const gstValid = verifyGstinChecksum(cleanGstin);
    const stateCode = (probe.companyStateCode || (gstValid ? cleanGstin.slice(0, 2) : "07")).padStart(2, "0");
    const panNumber = (probe.companyPan || (gstValid ? extractPanFromGstin(cleanGstin) : "")).toUpperCase();
    const panInfo = detectEntityConstitutionFromPan(panNumber);
    const defaultFlags = JSON.stringify({
      gst: Boolean(cleanGstin),
      ewayBill: Boolean(cleanGstin),
      tds: false,
      tcs: false,
      incomeTax: false,
      manufacturing: false,
      bom: false,
      jobWork: false,
      batchTracking: false,
      payroll: false,
      editLog: panInfo.mandatoryEditLog,
      legalConstitution: panInfo.constitution,
    });

    const validParentId =
      parentEntityIdRaw && parentEntityIdRaw !== "__NONE__" && parentEntityIdRaw !== "__AUTO_CREATE__"
        ? parentEntityIdRaw
        : null;
    if (validParentId) {
      const [parentExists] = await db
        .select({ id: entities.id, entity_role: entities.entity_role })
        .from(entities)
        .where(and(eq(entities.tenant_id, tenantId), eq(entities.id, validParentId)))
        .limit(1);
      if (!parentExists) {
        throw new Error("Selected parent company not found in this organization.");
      }
      if (parentExists.entity_role === "STANDALONE") {
        await db
          .update(entities)
          .set({ entity_role: "PARENT_HOLDING" })
          .where(and(eq(entities.tenant_id, tenantId), eq(entities.id, validParentId)));
      }
    }

    const [newEnt] = await db
      .insert(entities)
      .values({
        tenant_id: tenantId,
        parent_entity_id: validParentId,
        entity_role: entityRole || (validParentId ? "SUBSIDIARY" : "STANDALONE"),
        company_code: companyCodeOverride || deriveCompanyCode(cleanName),
        name: cleanName,
        pan_number: panNumber,
        is_gst_registered: Boolean(cleanGstin),
        gstin: cleanGstin,
        state_code: stateCode,
        branch_name: entityRole === "BRANCH" ? cleanName : "Head Office",
        feature_flags: defaultFlags,
      })
      .returning();
    createdEntity = newEnt;
    effectiveEntityId = newEnt.id;

    await updateJob({
      entity_id: newEnt.id,
      vouchers_total: probe.vouchersTotalCount,
      masters_count:
        probe.accountGroupsCount +
        probe.unitMastersCount +
        probe.godownsCount +
        probe.ledgersCount +
        probe.stockItemsCount,
      progress_pct: 18,
    });

    if (gstValid) {
      await db.insert(entityGstRegistrations).values({
        tenant_id: tenantId,
        entity_id: newEnt.id,
        label: `${getGstStateName(stateCode) || "Primary"} Registration`,
        state_name: getGstStateName(stateCode) || "India",
        state_code: stateCode,
        address_type: "Primary",
        registration_type: "Regular",
        gstin: cleanGstin,
        periodicity_gstr1: "Monthly",
        eway_applicable: true,
        eway_threshold_limit: "50000.00",
        is_primary: true,
        status: "Active",
      });
    }
  } else {
    const [existingEnt] = await db
      .select()
      .from(entities)
      .where(and(eq(entities.tenant_id, tenantId), eq(entities.id, effectiveEntityId)))
      .limit(1);
    if (!existingEnt) {
      throw new Error("Target company not found");
    }
    if (entityRole) {
      let validParentId: string | null = null;
      if (parentEntityIdRaw && parentEntityIdRaw !== "__NONE__" && parentEntityIdRaw !== effectiveEntityId) {
        const [pRow] = await db
          .select({ id: entities.id })
          .from(entities)
          .where(and(eq(entities.tenant_id, tenantId), eq(entities.id, parentEntityIdRaw)))
          .limit(1);
        validParentId = pRow?.id ?? null;
      }
      await db
        .update(entities)
        .set({
          entity_role: entityRole,
          parent_entity_id: entityRole === "PARENT_HOLDING" || entityRole === "STANDALONE" ? null : validParentId,
        })
        .where(and(eq(entities.tenant_id, tenantId), eq(entities.id, effectiveEntityId)));
    }
    await updateJob({ entity_id: effectiveEntityId, progress_pct: 12 });
  }

  let lastUpdateMs = 0;
  const summary = await parseTallyXmlModel(filePath, {
    dryRun: false,
    tenantId,
    entityId: effectiveEntityId,
    createdBy,
    mergeSimilarItems,
    approvedMergeMap,
    onProgress: async (p) => {
      const now = Date.now();
      if (p.phase === "PHASE_2_TRANSACTIONS" && now - lastUpdateMs < 900) return;
      lastUpdateMs = now;
      await updateJob({
        phase: p.phase,
        progress_pct: p.progressPct,
        masters_count: p.mastersCount,
        vouchers_processed: p.vouchersProcessed,
        imbalanced_count: p.imbalancedCount,
      });
    },
  });

  // Auto-enable per-company multiCurrencyEnabled when imported XML contains any foreign-currency vouchers
  const [fxHit] = await db
    .select({ id: vouchers.id, currency_code: vouchers.currency_code })
    .from(vouchers)
    .where(
      and(
        eq(vouchers.tenant_id, tenantId),
        eq(vouchers.entity_id, effectiveEntityId),
        or(ne(vouchers.currency_code, "INR"), ne(vouchers.exchange_rate, "1"))
      )
    )
    .limit(1);
  if (fxHit) {
    const [curEnt] = await db
      .select({ feature_flags: entities.feature_flags })
      .from(entities)
      .where(and(eq(entities.tenant_id, tenantId), eq(entities.id, effectiveEntityId)))
      .limit(1);
    let parsedFlags: Record<string, unknown> = {};
    try {
      const candidate = JSON.parse(curEnt?.feature_flags || "{}");
      parsedFlags = candidate && typeof candidate === "object" && !Array.isArray(candidate) ? (candidate as Record<string, unknown>) : {};
    } catch {
      parsedFlags = {};
    }
    if (!parsedFlags.multiCurrencyEnabled) {
      parsedFlags.multiCurrencyEnabled = true;
      parsedFlags.importExport = true;
      await db
        .update(entities)
        .set({ feature_flags: JSON.stringify(parsedFlags) })
        .where(and(eq(entities.tenant_id, tenantId), eq(entities.id, effectiveEntityId)));
    }
  }

  if (!autoCreateEntity && syncProfileFromXml) {
    const xmlGstin = (summary.companyGstin || "").trim().toUpperCase();
    const gstValid = verifyGstinChecksum(xmlGstin);
    const xmlState = (summary.companyStateCode || (gstValid ? xmlGstin.slice(0, 2) : "")).padStart(2, "0");
    const xmlPan = (summary.companyPan || (gstValid ? extractPanFromGstin(xmlGstin) : "")).toUpperCase();
    const profileUpdate: Partial<typeof entities.$inferInsert> = {};
    if (companyNameOverride) profileUpdate.name = companyNameOverride;
    else if (summary.companyName) profileUpdate.name = summary.companyName;
    if (xmlGstin) {
      profileUpdate.is_gst_registered = true;
      profileUpdate.gstin = xmlGstin;
    }
    if (xmlPan) profileUpdate.pan_number = xmlPan;
    if (xmlState && xmlState !== "00") profileUpdate.state_code = xmlState;
    if (summary.dateRange?.minDate) profileUpdate.books_beginning_from = summary.dateRange.minDate;
    if (Object.keys(profileUpdate).length > 0) {
      await db
        .update(entities)
        .set(profileUpdate)
        .where(and(eq(entities.tenant_id, tenantId), eq(entities.id, effectiveEntityId)));
    }
    if (gstValid) {
      const existingReg = await db
        .select({ id: entityGstRegistrations.id })
        .from(entityGstRegistrations)
        .where(
          and(
            eq(entityGstRegistrations.tenant_id, tenantId),
            eq(entityGstRegistrations.entity_id, effectiveEntityId),
            eq(entityGstRegistrations.gstin, xmlGstin)
          )
        )
        .limit(1);
      if (existingReg.length === 0) {
        await db
          .update(entityGstRegistrations)
          .set({ is_primary: false })
          .where(
            and(
              eq(entityGstRegistrations.tenant_id, tenantId),
              eq(entityGstRegistrations.entity_id, effectiveEntityId)
            )
          );
        await db.insert(entityGstRegistrations).values({
          tenant_id: tenantId,
          entity_id: effectiveEntityId,
          label: `${getGstStateName(xmlState) || "Primary"} Registration`,
          state_name: getGstStateName(xmlState) || "India",
          state_code: xmlState || "07",
          address_type: "Primary",
          registration_type: "Regular",
          gstin: xmlGstin,
          periodicity_gstr1: "Monthly",
          eway_applicable: true,
          eway_threshold_limit: "50000.00",
          is_primary: true,
          status: "Active",
        });
      }
    }
  }

  if (mergeGodownsToOne) {
    await db.transaction(async (tx) => {
      const existingMain = await tx
        .select()
        .from(godowns)
        .where(
          and(
            eq(godowns.tenant_id, tenantId),
            eq(godowns.entity_id, effectiveEntityId),
            eq(godowns.name, "Main Location")
          )
        )
        .limit(1);
      const mainGd =
        existingMain[0] ??
        (
          await tx
            .insert(godowns)
            .values({
              tenant_id: tenantId,
              entity_id: effectiveEntityId,
              name: "Main Location",
              parent_godown_name: "Primary",
            })
            .returning()
        )[0];

      await tx
        .update(inventoryItems)
        .set({ default_godown_id: mainGd.id })
        .where(and(eq(inventoryItems.tenant_id, tenantId), eq(inventoryItems.entity_id, effectiveEntityId)));
      await tx
        .update(voucherInventoryLines)
        .set({ godown_name: "Main Location" })
        .where(
          and(
            eq(voucherInventoryLines.tenant_id, tenantId),
            eq(voucherInventoryLines.entity_id, effectiveEntityId)
          )
        );
      await tx
        .update(inventoryMovements)
        .set({ godown_name: "Main Location" })
        .where(and(eq(inventoryMovements.tenant_id, tenantId), eq(inventoryMovements.entity_id, effectiveEntityId)));
      await tx
        .delete(godowns)
        .where(
          and(
            eq(godowns.tenant_id, tenantId),
            eq(godowns.entity_id, effectiveEntityId),
            ne(godowns.id, mainGd.id)
          )
        );
    });
  }

  await updateJob({
    status: "COMPLETED",
    phase: "COMPLETED",
    progress_pct: 100,
    entity_id: effectiveEntityId,
    masters_count:
      summary.accountGroupsCount +
      summary.unitMastersCount +
      summary.godownsCount +
      summary.ledgersCount +
      summary.stockItemsCount,
    vouchers_total: summary.vouchersTotalCount,
    vouchers_processed: summary.vouchersTotalCount,
    imbalanced_count: summary.imbalancedVouchersCount,
    summary_json: JSON.stringify(summary),
    summary_jsonb: {
      ...summary,
      options: { mergeSimilarItems },
    },
    completed_at: new Date(),
  });

  await appendTamperEvidentAuditLog({
    tenantId,
    actorUserId: createdBy,
    actorEmail: createdBy,
    action: "TALLY_XML_IMPORT_COMPLETED",
    resourceType: "xml_import",
    resourceId: effectiveEntityId,
    summary: `Imported "${originalFileName}" (${summary.vouchersTotalCount} vouchers, ${summary.ledgersCount} ledgers, ${summary.stockItemsCount} stock items, imbalanced: ${summary.imbalancedVouchersCount})`,
    after: {
      fileName: originalFileName,
      vouchersTotalCount: summary.vouchersTotalCount,
      ledgersCount: summary.ledgersCount,
      stockItemsCount: summary.stockItemsCount,
      imbalancedVouchersCount: summary.imbalancedVouchersCount,
    },
  });

  return { effectiveEntityId, createdEntity, summary };
}

const xmlQueueState = globalThis as typeof globalThis & { __myaccountXmlQueueRunning?: boolean };

/**
 * Strict single-worker serial FIFO queue runner.
 * Keeps web UI & APIs 100% responsive with zero concurrent RAM/DB spikes even when 12+ huge XMLs are queued together.
 */
function kickXmlImportQueue() {
  if (xmlQueueState.__myaccountXmlQueueRunning) return;
  xmlQueueState.__myaccountXmlQueueRunning = true;

  void (async () => {
    try {
      while (true) {
        const [nextJob] = await db
          .select()
          .from(xmlImportJobs)
          .where(eq(xmlImportJobs.status, "QUEUED"))
          .orderBy(asc(xmlImportJobs.file_size_bytes), asc(xmlImportJobs.created_at))
          .limit(1);

        if (!nextJob) break;

        try {
          const jobOpts =
            nextJob.summary_jsonb && typeof nextJob.summary_jsonb === "object"
              ? ((nextJob.summary_jsonb as Record<string, unknown>).options as Record<string, unknown> | undefined)
              : undefined;
          const mergeSimilarItems = Boolean(jobOpts?.mergeSimilarItems);
          const approvedMergeMap =
            jobOpts?.approvedMergeMap && typeof jobOpts.approvedMergeMap === "object" && !Array.isArray(jobOpts.approvedMergeMap)
              ? (jobOpts.approvedMergeMap as Record<string, string>)
              : undefined;

          await executeXmlImportPipeline({
            filePath: nextJob.file_path,
            originalFileName: nextJob.source_file_name,
            tenantId: nextJob.tenant_id,
            rawEntityId: nextJob.target_mode === "AUTO_CREATE" ? "__AUTO_CREATE__" : nextJob.entity_id || "",
            autoCreateEntity: nextJob.target_mode === "AUTO_CREATE",
            entityRole: nextJob.entity_role,
            parentEntityIdRaw: nextJob.parent_entity_id || "",
            companyNameOverride: nextJob.company_name_override,
            companyCodeOverride: nextJob.company_code_override,
            mergeGodownsToOne: nextJob.merge_godowns_to_one,
            syncProfileFromXml: nextJob.sync_profile_from_xml,
            mergeSimilarItems,
            approvedMergeMap,
            createdBy: nextJob.created_by || "bulk-xml-ui",
            jobId: nextJob.id,
          });
        } catch (err) {
          await db
            .update(xmlImportJobs)
            .set({
              status: "FAILED",
              phase: "FAILED",
              error_message: err instanceof Error ? err.message : "Background XML import failed",
              completed_at: new Date(),
              updated_at: new Date(),
            })
            .where(eq(xmlImportJobs.id, nextJob.id))
            .catch(() => {});
        } finally {
          if (nextJob.delete_file_after && nextJob.file_path) {
            await fs.unlink(nextJob.file_path).catch(() => {});
          }
        }
      }
    } finally {
      xmlQueueState.__myaccountXmlQueueRunning = false;
    }
  })();
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const jobId = url.searchParams.get("jobId") || "";
  const listServerFiles = url.searchParams.get("listServerFiles") === "true";

  if (!tenantId || !UUID_RX.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await ensureErpSchemaReady();

  if (jobId) {
    if (!UUID_RX.test(jobId)) return NextResponse.json({ error: "Invalid jobId UUID" }, { status: 400 });
    const [job] = await db
      .select()
      .from(xmlImportJobs)
      .where(and(eq(xmlImportJobs.tenant_id, tenantId), eq(xmlImportJobs.id, jobId)))
      .limit(1);
    if (!job) return NextResponse.json({ error: "Import job not found" }, { status: 404 });
    if (access.permissions.entityId && job.entity_id && access.permissions.entityId !== job.entity_id) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }
    return NextResponse.json({ ok: true, job });
  }

  const branchEntityId = access.permissions.entityId;
  const jobs = await db
    .select()
    .from(xmlImportJobs)
    .where(branchEntityId ? and(eq(xmlImportJobs.tenant_id, tenantId), eq(xmlImportJobs.entity_id, branchEntityId)) : eq(xmlImportJobs.tenant_id, tenantId))
    .orderBy(desc(xmlImportJobs.created_at))
    .limit(40);

  if (jobs.some((j) => j.status === "QUEUED")) kickXmlImportQueue();

  const serverFiles = listServerFiles && access.role === "MASTER_ADMIN" ? await listSafeServerXmlFiles() : [];
  return NextResponse.json({ ok: true, jobs, serverFiles });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const form = await request.formData().catch(() => null);
  if (!form) {
    return NextResponse.json({ error: "multipart/form-data required" }, { status: 400 });
  }

  const tenantId = String(form.get("tenantId") ?? "").trim();
  const rawEntityId = String(form.get("entityId") ?? "").trim();
  const autoCreateEntity =
    String(form.get("autoCreateEntity") ?? "false") === "true" ||
    rawEntityId === "__AUTO_CREATE__";
  const requestedRole = String(form.get("entityRole") ?? "").toUpperCase();
  const entityRole = ALLOWED_ROLES.has(requestedRole) ? requestedRole : "";
  const parentEntityIdRaw = String(form.get("parentEntityId") ?? "").trim();
  const companyNameOverride = String(form.get("companyNameOverride") ?? "").trim();
  const companyCodeOverride = String(form.get("companyCodeOverride") ?? "").trim().toUpperCase();
  const mode = String(form.get("mode") ?? "dry_run") === "import" ? "import" : "dry_run";
  const mergeGodownsToOne = String(form.get("mergeGodownsToOne") ?? "true") !== "false";
  const syncProfileFromXml = String(form.get("syncProfileFromXml") ?? "true") !== "false";
  const mergeSimilarItems = String(form.get("mergeSimilarItems") ?? "true") !== "false";
  const approvedMergeRaw = String(form.get("approvedMergeJson") ?? "").trim();
  let approvedMergeMap: Record<string, string> | undefined;
  if (approvedMergeRaw) {
    try {
      const parsedMap = JSON.parse(approvedMergeRaw) as unknown;
      if (parsedMap && typeof parsedMap === "object" && !Array.isArray(parsedMap)) {
        const cleanMap: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsedMap as Record<string, unknown>)) {
          if (typeof k === "string" && typeof v === "string" && k && v) cleanMap[k] = v;
        }
        if (Object.keys(cleanMap).length > 0) approvedMergeMap = cleanMap;
      }
    } catch {
      return NextResponse.json({ error: "Invalid approvedMergeJson payload." }, { status: 400 });
    }
  }
  const runInBackground = String(form.get("runInBackground") ?? "false") === "true";
  const serverXmlFileRaw = String(form.get("serverXmlFile") ?? "").trim();
  const uploadedFile = form.get("file");

  if (!tenantId || !UUID_RX.test(tenantId) || (!autoCreateEntity && !rawEntityId)) {
    return NextResponse.json(
      { error: "Valid tenantId UUID and entityId (or Auto-Create New Company) are required." },
      { status: 400 }
    );
  }
  if (!serverXmlFileRaw && !(uploadedFile instanceof File)) {
    return NextResponse.json(
      { error: "Select an XML file to upload OR pick a file already stored on the VPS server." },
      { status: 400 }
    );
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access || (mode === "import" && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json(
      { error: "RBAC: Only Main User (Master Admin) can run bulk XML import (updates company GST & module settings)." },
      { status: 403 }
    );
  }
  if (access.permissions.entityId) {
    if (autoCreateEntity || !rawEntityId || rawEntityId !== access.permissions.entityId) {
      return NextResponse.json({ error: "Branch-restricted user can only import XML into their assigned company." }, { status: 403 });
    }
  }
  if (
    parentEntityIdRaw &&
    parentEntityIdRaw !== "__NONE__" &&
    parentEntityIdRaw !== "__AUTO_CREATE__" &&
    !UUID_RX.test(parentEntityIdRaw)
  ) {
    return NextResponse.json({ error: "Valid UUID parentEntityId required." }, { status: 400 });
  }
  if (!autoCreateEntity && rawEntityId && rawEntityId !== "__AUTO_CREATE__") {
    if (!UUID_RX.test(rawEntityId)) {
      return NextResponse.json({ error: "Valid UUID entityId required." }, { status: 400 });
    }
    const [targetCheck] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.tenant_id, tenantId), eq(entities.id, rawEntityId)))
      .limit(1);
    if (!targetCheck) {
      return NextResponse.json({ error: "Target company not found in this tenant." }, { status: 404 });
    }
  }

  await ensureErpSchemaReady();

  let workingPath = "";
  let originalFileName = "";
  let fileSizeBytes = 0;
  let deleteFileAfter = false;

  try {
    if (serverXmlFileRaw) {
      if (access.role !== "MASTER_ADMIN") {
        return NextResponse.json({ error: "Master Admin role required to import server-staged XML files." }, { status: 403 });
      }
      const safeBase = sanitizeServerXmlBasename(serverXmlFileRaw);
      if (!safeBase) {
        return NextResponse.json({ error: "Invalid server XML file name." }, { status: 400 });
      }
      const resolved = path.join(/*turbopackIgnore: true*/ getServerXmlDir(), safeBase);
      const st = await fs.stat(resolved).catch(() => null);
      if (!st || !st.isFile()) {
        return NextResponse.json({ error: `Server XML file not found: ${safeBase}` }, { status: 404 });
      }
      workingPath = resolved;
      originalFileName = safeBase;
      fileSizeBytes = st.size;
      deleteFileAfter = false;
    } else if (uploadedFile instanceof File) {
      const jobsDir = getJobsTempDir();
      await fs.mkdir(jobsDir, { recursive: true });
      const tmpName = `tally-upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.xml`;
      workingPath = path.join(/*turbopackIgnore: true*/ jobsDir, tmpName);
      originalFileName = uploadedFile.name || tmpName;
      fileSizeBytes = uploadedFile.size || 0;
      deleteFileAfter = true;

      if (originalFileName.toLowerCase().endsWith(".gz")) {
        if (fileSizeBytes > 100 * 1024 * 1024) {
          return NextResponse.json({ error: "Compressed XML (.gz) exceeds 100 MB upload limit." }, { status: 400 });
        }
        const rawBuf = Buffer.from(await uploadedFile.arrayBuffer());
        const xmlBuf = await gunzip(rawBuf, { maxOutputLength: 512 * 1024 * 1024 });
        await fs.writeFile(workingPath, xmlBuf);
        fileSizeBytes = xmlBuf.length;
      } else {
        // Stream directly to VPS disk to avoid buffering 500MB+ XML in Node RAM
        const webStream = uploadedFile.stream();
        await pipeline(Readable.fromWeb(webStream as never), createWriteStream(workingPath));
      }
    }

    if (mode === "dry_run") {
      const summary = await parseTallyXmlModel(workingPath, {
        dryRun: true,
        tenantId,
        entityId: rawEntityId === "__AUTO_CREATE__" ? "00000000-0000-0000-0000-000000000000" : rawEntityId,
        createdBy: user.email || "bulk-xml-ui",
        mergeSimilarItems,
        approvedMergeMap,
      });
      if (deleteFileAfter) await fs.unlink(workingPath).catch(() => {});
      return NextResponse.json({
        ok: true,
        mode,
        autoCreateEntity,
        fileName: originalFileName,
        summary,
      });
    }

    // Detached 2-Phase Serial Background Queue (Rule #25): copy-to-server already complete -> return 202 immediately
    if (runInBackground || fileSizeBytes > 15 * 1024 * 1024) {
      const existingActive = await db
        .select({ id: xmlImportJobs.id, status: xmlImportJobs.status })
        .from(xmlImportJobs)
        .where(
          and(
            eq(xmlImportJobs.tenant_id, tenantId),
            eq(xmlImportJobs.source_file_name, originalFileName),
            inArray(xmlImportJobs.status, ["QUEUED", "RUNNING"])
          )
        )
        .limit(1);
      if (existingActive.length > 0) {
        if (deleteFileAfter && workingPath) await fs.unlink(workingPath).catch(() => {});
        return NextResponse.json(
          {
            ok: true,
            duplicateSkipped: true,
            background: true,
            jobId: existingActive[0].id,
            message: `"${originalFileName}" is already ${existingActive[0].status} in the background queue.`,
          },
          { status: 200 }
        );
      }

      const [job] = await db
        .insert(xmlImportJobs)
        .values({
          tenant_id: tenantId,
          entity_id: !autoCreateEntity && rawEntityId ? rawEntityId : null,
          target_mode: autoCreateEntity ? "AUTO_CREATE" : "EXISTING",
          entity_role: entityRole || "SUBSIDIARY",
          parent_entity_id:
            parentEntityIdRaw && parentEntityIdRaw !== "__NONE__" && parentEntityIdRaw !== "__AUTO_CREATE__"
              ? parentEntityIdRaw
              : null,
          company_name_override: companyNameOverride,
          company_code_override: companyCodeOverride,
          source_file_name: originalFileName,
          file_path: workingPath,
          file_size_bytes: fileSizeBytes,
          delete_file_after: deleteFileAfter,
          merge_godowns_to_one: mergeGodownsToOne,
          sync_profile_from_xml: syncProfileFromXml,
          summary_jsonb: {
            options: {
              mergeSimilarItems,
              ...(approvedMergeMap ? { approvedMergeMap } : {}),
            },
          },
          status: "QUEUED",
          phase: "QUEUED",
          progress_pct: 2,
          created_by: user.email || "bulk-xml-ui",
        })
        .returning();

      kickXmlImportQueue();

      return NextResponse.json(
        {
          ok: true,
          background: true,
          jobId: job.id,
          job,
          message: `Copied "${originalFileName}" to server & queued for Phase 1 (Masters) -> Phase 2 (Transactions). Web page stays completely free!`,
        },
        { status: 202 }
      );
    }

    // Synchronous path for small XMLs (< 15MB) when user explicitly requests foreground execution
    const res = await executeXmlImportPipeline({
      filePath: workingPath,
      originalFileName,
      tenantId,
      rawEntityId,
      autoCreateEntity,
      entityRole,
      parentEntityIdRaw,
      companyNameOverride,
      companyCodeOverride,
      mergeGodownsToOne,
      syncProfileFromXml,
      mergeSimilarItems,
      approvedMergeMap,
      createdBy: user.email || "bulk-xml-ui",
    });
    if (deleteFileAfter) await fs.unlink(workingPath).catch(() => {});

    return NextResponse.json({
      ok: true,
      mode,
      entityId: res.effectiveEntityId,
      createdEntity: res.createdEntity,
      mergedGodownsToOne: mergeGodownsToOne,
      summary: res.summary,
    });
  } catch (err) {
    if (deleteFileAfter && workingPath) await fs.unlink(workingPath).catch(() => {});
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "XML processing failed" },
      { status: 500 }
    );
  }
}
