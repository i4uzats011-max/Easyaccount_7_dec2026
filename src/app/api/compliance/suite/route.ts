import crypto from "node:crypto";
import { NextResponse, connection } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, mlModelRegistry, partyProfiles, voucherAttachments, vouchers } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import {
  DEFAULT_COMPLIANCE_PROFILE,
  buildStatutoryCalendarTasks,
  computeCmaProjection,
  scanVouchersForSft61A,
  type ClientTaskRecord,
  type ComplianceServiceKey,
  type ComplianceSuiteProfile,
  type DataTransferReceipt,
  type DmsDocRecord,
  type RocFilingRecord,
  type ServiceTaxRecord,
  type VatReturnRecord,
} from "@/lib/compliance-suite";
import {
  maskPan,
  type AssesseeClientRecord,
  type EProceedingRecord,
} from "@/lib/tax-workbench";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function storeKey(tenantId: string): string {
  return `compliance_suite_store:${tenantId}`;
}

interface ComplianceSuiteStore {
  profile: ComplianceSuiteProfile;
  rocFilings: RocFilingRecord[];
  cmaSnapshots: Array<{ id: string; entityId: string; savedAt: string; input: Record<string, unknown>; rows: unknown[] }>;
  transfers: DataTransferReceipt[];
  tasks: ClientTaskRecord[];
  dmsDocs: DmsDocRecord[];
  vatReturns: VatReturnRecord[];
  serviceTaxReturns: ServiceTaxRecord[];
  assessees: AssesseeClientRecord[];
  eProceedings: EProceedingRecord[];
  practiceSetup: {
    defaultYear: string;
    auditorFirm: string;
    auditorMemNo: string;
    auditorFrn: string;
    trpName: string;
    trpId: string;
    officeEmail: string;
    officePhone: string;
    updatedAt?: string;
  };
}

const DEFAULT_PRACTICE_SETUP = {
  defaultYear: "AY_2026_27",
  auditorFirm: "",
  auditorMemNo: "",
  auditorFrn: "",
  trpName: "",
  trpId: "",
  officeEmail: "",
  officePhone: "",
};

function emptyStore(): ComplianceSuiteStore {
  return {
    profile: DEFAULT_COMPLIANCE_PROFILE,
    rocFilings: [],
    cmaSnapshots: [],
    transfers: [],
    tasks: [],
    dmsDocs: [],
    vatReturns: [],
    serviceTaxReturns: [],
    assessees: [],
    eProceedings: [],
    practiceSetup: DEFAULT_PRACTICE_SETUP,
  };
}

function normalizeStore(raw: Partial<ComplianceSuiteStore> | null | undefined): ComplianceSuiteStore {
  const r = raw && typeof raw === "object" ? raw : {};
  return {
    profile: r.profile?.mode ? r.profile : DEFAULT_COMPLIANCE_PROFILE,
    rocFilings: Array.isArray(r.rocFilings) ? r.rocFilings : [],
    cmaSnapshots: Array.isArray(r.cmaSnapshots) ? r.cmaSnapshots : [],
    transfers: Array.isArray(r.transfers) ? r.transfers : [],
    tasks: Array.isArray(r.tasks) ? r.tasks : [],
    dmsDocs: Array.isArray(r.dmsDocs) ? r.dmsDocs : [],
    vatReturns: Array.isArray(r.vatReturns) ? r.vatReturns : [],
    serviceTaxReturns: Array.isArray(r.serviceTaxReturns) ? r.serviceTaxReturns : [],
    assessees: Array.isArray(r.assessees) ? r.assessees : [],
    eProceedings: Array.isArray(r.eProceedings) ? r.eProceedings : [],
    practiceSetup: r.practiceSetup && typeof r.practiceSetup === "object"
      ? { ...DEFAULT_PRACTICE_SETUP, ...r.practiceSetup }
      : DEFAULT_PRACTICE_SETUP,
  };
}

async function loadStore(tenantId: string): Promise<ComplianceSuiteStore> {
  const [row] = await db
    .select({ jsonb: mlModelRegistry.parameters_jsonb })
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, storeKey(tenantId)))
    .limit(1);
  if (!row?.jsonb || typeof row.jsonb !== "object") return emptyStore();
  return normalizeStore(row.jsonb as Partial<ComplianceSuiteStore>);
}

async function mutateStoreLocked(
  tenantId: string,
  fn: (cur: ComplianceSuiteStore) => ComplianceSuiteStore
): Promise<ComplianceSuiteStore> {
  const key = storeKey(tenantId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    const [row] = await tx.select().from(mlModelRegistry).where(eq(mlModelRegistry.model_key, key)).limit(1);
    const cur = normalizeStore(row?.parameters_jsonb as Partial<ComplianceSuiteStore> | undefined);
    const next = fn(cur);
    const jsonText = JSON.stringify(next);
    if (row) {
      await tx
        .update(mlModelRegistry)
        .set({
          parameters_json: jsonText,
          parameters_jsonb: next as unknown as Record<string, unknown>,
          samples_trained: next.rocFilings.length + next.transfers.length,
          last_tuned_at: new Date(),
        })
        .where(eq(mlModelRegistry.id, row.id));
    } else {
      await tx.insert(mlModelRegistry).values({
        model_key: key,
        parameters_json: jsonText,
        parameters_jsonb: next as unknown as Record<string, unknown>,
        samples_trained: next.rocFilings.length + next.transfers.length,
        last_tuned_at: new Date(),
        tuning_window: "COMPLIANCE_SUITE_JSONB",
      });
    }
    return next;
  });
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const entityId = url.searchParams.get("entityId") || "";
  const profileOnly = url.searchParams.get("profileOnly") === "1";
  if (!UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const effectiveEntityId = access.permissions.entityId || (UUID_RE.test(entityId) ? entityId : "");

  const store = await loadStore(tenantId);
  if (profileOnly) {
    return NextResponse.json({ ok: true, profile: store.profile, openTasksCount: store.tasks.filter((t) => t.status !== "DONE").length });
  }
  const vList = await db
    .select({
      id: vouchers.id,
      voucher_number: vouchers.voucher_number,
      voucher_type: vouchers.voucher_type,
      posting_date: vouchers.posting_date,
      party_name: vouchers.party_name,
      total_amount: vouchers.total_amount,
      narration: vouchers.narration,
      status: vouchers.status,
    })
    .from(vouchers)
    .where(
      effectiveEntityId
        ? and(eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, effectiveEntityId), eq(vouchers.status, "POSTED"))
        : and(eq(vouchers.tenant_id, tenantId), eq(vouchers.status, "POSTED"))
    )
    .orderBy(desc(vouchers.posting_date))
    .limit(500);

  const sft = scanVouchersForSft61A(vList);

  const [vCntRes, pCntRes, attCntRes, missingGstPartyRes] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(vouchers)
      .where(
        effectiveEntityId
          ? and(eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, effectiveEntityId))
          : eq(vouchers.tenant_id, tenantId)
      ),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(partyProfiles)
      .where(eq(partyProfiles.tenant_id, tenantId)),
    db
      .select({ count: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(file_size), 0)::bigint` })
      .from(voucherAttachments)
      .where(eq(voucherAttachments.tenant_id, tenantId))
      .catch(() => [{ count: 0, bytes: 0 }]),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(partyProfiles)
      .where(and(eq(partyProfiles.tenant_id, tenantId), sql`coalesce(gstin, '') = '' AND coalesce(pan, '') = ''`))
      .catch(() => [{ count: 0 }]),
  ]);

  const storageStats = {
    totalVouchers: Number(vCntRes[0]?.count || 0),
    totalParties: Number(pCntRes[0]?.count || 0),
    totalAttachments: Number(attCntRes[0]?.count || 0),
    attachmentsBytes: Number(attCntRes[0]?.bytes || 0),
    dmsRecords: store.dmsDocs.length,
    rocRecords: store.rocFilings.length,
    vatRecords: store.vatReturns.length,
    serviceTaxRecords: store.serviceTaxReturns.length,
    tasksCount: store.tasks.length,
  };

  const auditChecks = {
    openTasks: store.tasks.filter((t) => t.status !== "DONE").length,
    sftTriggers: sft.rows.length,
    sftExposure: sft.totalExposure,
    partiesMissingTaxId: Number(missingGstPartyRes[0]?.count || 0),
    pendingRoc: store.rocFilings.filter((r) => r.status !== "FILED").length,
    openVat: store.vatReturns.filter((v) => v.status !== "FILED").length,
    openServiceTax: store.serviceTaxReturns.filter((s) => s.status === "OPEN" || s.status === "APPEAL").length,
  };

  return NextResponse.json({
    ok: true,
    store,
    sft,
    storageStats,
    auditChecks,
    postedVouchersScanned: vList.length,
  });
}

const serviceEnum = z.enum(["erp", "gst", "itr", "tds", "audit", "roc", "cma", "sft", "xbrl"]);

const actionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("save_profile"),
    tenantId: z.string().uuid(),
    mode: z.enum(["FULL_ERP", "COMPLIANCE_SUITE"]),
    services: z.array(serviceEnum).min(1),
  }),
  z.object({
    action: z.literal("upsert_roc_filing"),
    tenantId: z.string().uuid(),
    id: z.string().max(80).optional(),
    formCode: z.string().min(2).max(24),
    fy: z.string().min(4).max(16),
    dueDate: z.string().max(16),
    srn: z.string().max(40).optional().default(""),
    status: z.enum(["PENDING", "DRAFT", "FILED", "LATE_FEE"]),
    remarks: z.string().max(300).optional().default(""),
  }),
  z.object({
    action: z.literal("delete_roc_filing"),
    tenantId: z.string().uuid(),
    id: z.string().min(2).max(80),
  }),
  z.object({
    action: z.literal("save_cma_projection"),
    tenantId: z.string().uuid(),
    entityId: z.string().max(64).optional().default(""),
    input: z.object({
      baseYearLabel: z.string().min(4).max(16),
      revenue: z.number().nonnegative(),
      cogs: z.number().nonnegative(),
      opex: z.number().nonnegative(),
      depreciation: z.number().nonnegative(),
      interest: z.number().nonnegative(),
      taxRatePct: z.number().min(0).max(50),
      currentAssets: z.number().nonnegative(),
      currentLiabilitiesExclBank: z.number().nonnegative(),
      termDebt: z.number().nonnegative(),
      netWorth: z.number().nonnegative(),
      revenueGrowthPct: z.number().min(-50).max(200),
      workingCapitalReqPct: z.number().min(0).max(100).optional().default(25),
    }),
  }),
  z.object({
    action: z.literal("upsert_task"),
    tenantId: z.string().uuid(),
    id: z.string().max(80).optional(),
    title: z.string().min(2).max(200),
    category: z.enum(["GST", "ITR", "TDS", "AUDIT", "ROC", "SFT", "CLIENT"]).default("GST"),
    dueDate: z.string().max(16),
    assignee: z.string().max(80).optional().default("CA Team"),
    priority: z.enum(["HIGH", "MEDIUM", "LOW"]).default("MEDIUM"),
    status: z.enum(["OPEN", "IN_PROGRESS", "DONE"]).default("OPEN"),
    remarks: z.string().max(300).optional().default(""),
  }),
  z.object({
    action: z.literal("delete_task"),
    tenantId: z.string().uuid(),
    id: z.string().min(2).max(80),
  }),
  z.object({
    action: z.literal("seed_statutory_calendar"),
    tenantId: z.string().uuid(),
    fyStartYear: z.number().int().min(2017).max(2040).default(2026),
    constitution: z.string().max(40).optional(),
    isGstRegistered: z.boolean().optional(),
    tdsEnabled: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("upsert_dms_doc"),
    tenantId: z.string().uuid(),
    id: z.string().max(80).optional(),
    title: z.string().min(2).max(160),
    category: z.enum(["ITR", "GST", "TDS", "AUDIT", "ROC", "CUSTOMS", "BANK", "KYC", "OTHER"]).default("OTHER"),
    fy: z.string().max(16).default("2025-26"),
    refNo: z.string().max(64).optional().default(""),
    fileUrl: z.string().max(400).optional().default(""),
    tags: z.string().max(160).optional().default(""),
    notes: z.string().max(400).optional().default(""),
  }),
  z.object({
    action: z.literal("delete_dms_doc"),
    tenantId: z.string().uuid(),
    id: z.string().min(2).max(80),
  }),
  z.object({
    action: z.literal("upsert_vat_return"),
    tenantId: z.string().uuid(),
    id: z.string().max(80).optional(),
    stateName: z.string().min(2).max(60),
    returnType: z.enum(["DVAT-16", "VAT-200", "FORM-231", "CST-I", "ASSESSMENT", "OTHER"]).default("DVAT-16"),
    period: z.string().min(2).max(32),
    grossTurnover: z.number().nonnegative().default(0),
    taxableTurnover: z.number().nonnegative().default(0),
    outputVat: z.number().nonnegative().default(0),
    inputVatCredit: z.number().nonnegative().default(0),
    status: z.enum(["PENDING", "DRAFT", "FILED", "APPEAL"]).default("PENDING"),
    remarks: z.string().max(300).optional().default(""),
  }),
  z.object({
    action: z.literal("delete_vat_return"),
    tenantId: z.string().uuid(),
    id: z.string().min(2).max(80),
  }),
  z.object({
    action: z.literal("upsert_service_tax"),
    tenantId: z.string().uuid(),
    id: z.string().max(80).optional(),
    stcNumber: z.string().max(32).optional().default(""),
    period: z.string().min(2).max(40),
    serviceCategory: z.string().max(120).optional().default("General Taxable Service"),
    taxableValue: z.number().nonnegative().default(0),
    serviceTaxAmount: z.number().nonnegative().default(0),
    cenvatCredit: z.number().nonnegative().default(0),
    interestPenalty: z.number().nonnegative().default(0),
    noticeRef: z.string().max(80).optional().default(""),
    status: z.enum(["OPEN", "FILED", "SVLDRS_CLOSED", "APPEAL"]).default("OPEN"),
    remarks: z.string().max(300).optional().default(""),
  }),
  z.object({
    action: z.literal("delete_service_tax"),
    tenantId: z.string().uuid(),
    id: z.string().min(2).max(80),
  }),
  z.object({
    action: z.literal("upsert_assessee"),
    tenantId: z.string().uuid(),
    id: z.string().max(80).optional(),
    codeNo: z.string().max(24).optional().default(""),
    name: z.string().min(2).max(160),
    signingPerson: z.string().max(160).optional().default(""),
    pan: z.string().max(12).optional().default(""),
    clientGroup: z.string().max(80).optional().default("General"),
    mobile: z.string().max(20).optional().default(""),
    email: z.string().max(120).optional().default(""),
    constitution: z.string().max(40).optional().default("INDIVIDUAL"),
    itrForm: z.string().max(20).optional().default("ITR-1"),
    isDeactive: z.boolean().optional().default(false),
    yearKey: z.string().max(24).optional().default("AY_2026_27"),
    filingStatus: z.enum(["PENDING", "FILED", "EVERIFY_PENDING"]).optional().default("PENDING"),
    remarks: z.string().max(300).optional().default(""),
  }),
  z.object({
    action: z.literal("set_assessee_ay_status"),
    tenantId: z.string().uuid(),
    id: z.string().min(2).max(80),
    yearKey: z.string().min(2).max(24),
    filingStatus: z.enum(["PENDING", "FILED", "EVERIFY_PENDING"]),
  }),
  z.object({
    action: z.literal("delete_assessee"),
    tenantId: z.string().uuid(),
    id: z.string().min(2).max(80),
  }),
  z.object({
    action: z.literal("upsert_eproceeding"),
    tenantId: z.string().uuid(),
    id: z.string().max(80).optional(),
    clientId: z.string().max(80).optional().default(""),
    clientName: z.string().min(2).max(160),
    pan: z.string().max(12).optional().default(""),
    section: z.enum(["143(1)", "143(2)", "148", "142(1)", "154", "133(6)", "245", "OTHER"]).default("143(1)"),
    din: z.string().max(60).optional().default(""),
    ay: z.string().max(20).optional().default("2026-27"),
    noticeDate: z.string().max(16).optional().default(""),
    dueDate: z.string().max(16).optional().default(""),
    status: z.enum(["OPEN", "SUBMITTED", "CLOSED", "APPEAL"]).default("OPEN"),
    remarks: z.string().max(300).optional().default(""),
  }),
  z.object({
    action: z.literal("delete_eproceeding"),
    tenantId: z.string().uuid(),
    id: z.string().min(2).max(80),
  }),
  z.object({
    action: z.literal("save_practice_setup"),
    tenantId: z.string().uuid(),
    defaultYear: z.string().max(24).default("AY_2026_27"),
    auditorFirm: z.string().max(120).optional().default(""),
    auditorMemNo: z.string().max(40).optional().default(""),
    auditorFrn: z.string().max(40).optional().default(""),
    trpName: z.string().max(120).optional().default(""),
    trpId: z.string().max(40).optional().default(""),
    officeEmail: z.string().max(120).optional().default(""),
    officePhone: z.string().max(30).optional().default(""),
  }),
  z.object({
    action: z.literal("authenticated_transfer"),
    tenantId: z.string().uuid(),
    entityId: z.string().max(64).optional().default(""),
    sourceModule: z.enum(["ERP_BOOKS", "erp", "gst", "itr", "tds", "audit", "roc", "cma", "sft", "xbrl"]),
    targetModule: serviceEnum,
  }),
]);

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canPost) {
    return NextResponse.json({ error: "Authenticated posting access required" }, { status: 403 });
  }

  if (d.action === "save_profile") {
    const uniqServices = Array.from(new Set(d.services)) as ComplianceServiceKey[];
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      profile: {
        mode: d.mode,
        services: uniqServices,
        updatedAt: new Date().toISOString(),
      },
    }));
    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      actorUserId: user.id,
      actorEmail: user.email,
      action: "COMPLIANCE_PROFILE_UPDATED",
      resourceType: "COMPLIANCE_SUITE",
      resourceId: d.tenantId,
      summary: `Updated workspace mode=${d.mode}, services=[${uniqServices.join(", ")}]`,
      after: next.profile as unknown as Record<string, unknown>,
    });
    return NextResponse.json({ ok: true, store: next });
  }

  if (d.action === "upsert_roc_filing") {
    const rec: RocFilingRecord = {
      id: d.id?.trim() || `roc_${crypto.randomUUID().slice(0, 8)}`,
      formCode: d.formCode.trim().toUpperCase(),
      fy: d.fy.trim(),
      dueDate: d.dueDate.trim(),
      srn: d.srn.trim().toUpperCase(),
      status: d.status,
      remarks: d.remarks.trim(),
      updatedAt: new Date().toISOString(),
    };
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      rocFilings: [rec, ...cur.rocFilings.filter((x) => x.id !== rec.id)].slice(0, 200),
    }));
    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      actorUserId: user.id,
      actorEmail: user.email,
      action: "ROC_FILING_UPSERTED",
      resourceType: "ROC_FILING",
      resourceId: rec.id,
      summary: `ROC ${rec.formCode} (${rec.fy}) status=${rec.status} SRN=${rec.srn || "—"}`,
      after: rec as unknown as Record<string, unknown>,
    });
    return NextResponse.json({ ok: true, filing: rec, store: next });
  }

  if (d.action === "delete_roc_filing") {
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      rocFilings: cur.rocFilings.filter((x) => x.id !== d.id),
    }));
    return NextResponse.json({ ok: true, store: next });
  }

  if (d.action === "save_cma_projection") {
    const rows = computeCmaProjection(d.input);
    const snap = {
      id: `cma_${crypto.randomUUID().slice(0, 8)}`,
      entityId: d.entityId || "",
      savedAt: new Date().toISOString(),
      input: d.input as unknown as Record<string, unknown>,
      rows,
    };
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      cmaSnapshots: [snap, ...cur.cmaSnapshots].slice(0, 20),
    }));
    return NextResponse.json({ ok: true, snapshot: snap, store: next });
  }

  if (d.action === "upsert_task") {
    const rec: ClientTaskRecord = {
      id: d.id?.trim() || `tsk_${crypto.randomUUID().slice(0, 8)}`,
      title: d.title.trim(),
      category: d.category,
      dueDate: d.dueDate.trim(),
      assignee: d.assignee.trim() || "CA Team",
      priority: d.priority,
      status: d.status,
      remarks: d.remarks.trim(),
      updatedAt: new Date().toISOString(),
    };
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      tasks: [rec, ...cur.tasks.filter((x) => x.id !== rec.id)]
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
        .slice(0, 300),
    }));
    return NextResponse.json({ ok: true, task: rec, store: next });
  }

  if (d.action === "delete_task") {
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      tasks: cur.tasks.filter((x) => x.id !== d.id),
    }));
    return NextResponse.json({ ok: true, store: next });
  }

  if (d.action === "seed_statutory_calendar") {
    const c = (d.constitution || "").trim().toUpperCase();
    const isCompany = c === "PRIVATE_LIMITED" || c === "PUBLIC_LIMITED" || c === "OPC";
    const isLlp = c === "LLP";
    const seeded = buildStatutoryCalendarTasks(
      d.fyStartYear,
      d.constitution !== undefined
        ? {
            isCompany,
            isLlp,
            isGstRegistered: Boolean(d.isGstRegistered),
            tdsEnabled: Boolean(d.tdsEnabled),
          }
        : undefined
    );
    const next = await mutateStoreLocked(d.tenantId, (cur) => {
      const existingKeys = new Set(cur.tasks.map((t) => `${t.title}|${t.dueDate}`));
      const toAdd: ClientTaskRecord[] = seeded
        .filter((s) => !existingKeys.has(`${s.title}|${s.dueDate}`))
        .map((s) => ({
          ...s,
          id: `cal_${crypto.randomUUID().slice(0, 8)}`,
          updatedAt: new Date().toISOString(),
        }));
      return {
        ...cur,
        tasks: [...cur.tasks, ...toAdd]
          .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
          .slice(0, 300),
      };
    });
    return NextResponse.json({ ok: true, store: next });
  }

  if (d.action === "upsert_dms_doc") {
    const safeUrl = d.fileUrl.trim();
    if (safeUrl && !/^(https?:\/\/|\/)/i.test(safeUrl)) {
      return NextResponse.json({ error: "Document link must start with https://, http://, or /" }, { status: 400 });
    }
    const rec: DmsDocRecord = {
      id: d.id?.trim() || `dms_${crypto.randomUUID().slice(0, 8)}`,
      title: d.title.trim(),
      category: d.category,
      fy: d.fy.trim(),
      refNo: d.refNo.trim(),
      fileUrl: safeUrl,
      tags: d.tags.trim(),
      notes: d.notes.trim(),
      updatedAt: new Date().toISOString(),
    };
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      dmsDocs: [rec, ...cur.dmsDocs.filter((x) => x.id !== rec.id)].slice(0, 500),
    }));
    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      actorUserId: user.id,
      actorEmail: user.email,
      action: "DMS_DOC_UPSERTED",
      resourceType: "DMS_VAULT",
      resourceId: rec.id,
      summary: `DMS [${rec.category}/${rec.fy}] ${rec.title}`,
      after: rec as unknown as Record<string, unknown>,
    });
    return NextResponse.json({ ok: true, doc: rec, store: next });
  }

  if (d.action === "delete_dms_doc") {
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      dmsDocs: cur.dmsDocs.filter((x) => x.id !== d.id),
    }));
    return NextResponse.json({ ok: true, store: next });
  }

  if (d.action === "upsert_vat_return") {
    const rec: VatReturnRecord = {
      id: d.id?.trim() || `vat_${crypto.randomUUID().slice(0, 8)}`,
      stateName: d.stateName.trim(),
      returnType: d.returnType,
      period: d.period.trim(),
      grossTurnover: d.grossTurnover,
      taxableTurnover: d.taxableTurnover,
      outputVat: d.outputVat,
      inputVatCredit: d.inputVatCredit,
      netPayable: Math.round((d.outputVat - d.inputVatCredit) * 100) / 100,
      status: d.status,
      remarks: d.remarks.trim(),
      updatedAt: new Date().toISOString(),
    };
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      vatReturns: [rec, ...cur.vatReturns.filter((x) => x.id !== rec.id)].slice(0, 200),
    }));
    return NextResponse.json({ ok: true, vatReturn: rec, store: next });
  }

  if (d.action === "delete_vat_return") {
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      vatReturns: cur.vatReturns.filter((x) => x.id !== d.id),
    }));
    return NextResponse.json({ ok: true, store: next });
  }

  if (d.action === "upsert_service_tax") {
    const rec: ServiceTaxRecord = {
      id: d.id?.trim() || `st3_${crypto.randomUUID().slice(0, 8)}`,
      stcNumber: d.stcNumber.trim().toUpperCase(),
      period: d.period.trim(),
      serviceCategory: d.serviceCategory.trim(),
      taxableValue: d.taxableValue,
      serviceTaxAmount: d.serviceTaxAmount,
      cenvatCredit: d.cenvatCredit,
      interestPenalty: d.interestPenalty,
      noticeRef: d.noticeRef.trim(),
      status: d.status,
      remarks: d.remarks.trim(),
      updatedAt: new Date().toISOString(),
    };
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      serviceTaxReturns: [rec, ...cur.serviceTaxReturns.filter((x) => x.id !== rec.id)].slice(0, 200),
    }));
    return NextResponse.json({ ok: true, serviceTax: rec, store: next });
  }

  if (d.action === "delete_service_tax") {
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      serviceTaxReturns: cur.serviceTaxReturns.filter((x) => x.id !== d.id),
    }));
    return NextResponse.json({ ok: true, store: next });
  }

  if (d.action === "upsert_assessee") {
    const cleanPan = d.pan.trim().toUpperCase();
    const id = d.id?.trim() || `cli_${crypto.randomUUID().slice(0, 8)}`;
    const next = await mutateStoreLocked(d.tenantId, (cur) => {
      const existing = cur.assessees.find((x) => x.id === id);
      const nextCode = d.codeNo.trim() || existing?.codeNo || String(cur.assessees.length + 1).padStart(2, "0");
      const rec: AssesseeClientRecord = {
        id,
        codeNo: nextCode,
        name: d.name.trim().toUpperCase(),
        signingPerson: d.signingPerson.trim().toUpperCase(),
        pan: cleanPan,
        clientGroup: d.clientGroup.trim() || "General",
        mobile: d.mobile.trim(),
        email: d.email.trim(),
        constitution: d.constitution.trim() || "INDIVIDUAL",
        itrForm: d.itrForm.trim().toUpperCase() || "ITR-1",
        isDeactive: Boolean(d.isDeactive),
        ayStatuses: {
          ...(existing?.ayStatuses || {}),
          [d.yearKey]: d.filingStatus,
        },
        remarks: d.remarks.trim(),
        updatedAt: new Date().toISOString(),
      };
      return {
        ...cur,
        assessees: [rec, ...cur.assessees.filter((x) => x.id !== id)]
          .sort((a, b) => a.codeNo.localeCompare(b.codeNo, undefined, { numeric: true }))
          .slice(0, 2000),
      };
    });
    return NextResponse.json({ ok: true, store: next });
  }

  if (d.action === "set_assessee_ay_status") {
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      assessees: cur.assessees.map((a) =>
        a.id === d.id
          ? {
              ...a,
              ayStatuses: { ...(a.ayStatuses || {}), [d.yearKey]: d.filingStatus },
              updatedAt: new Date().toISOString(),
            }
          : a
      ),
    }));
    return NextResponse.json({ ok: true, store: next });
  }

  if (d.action === "delete_assessee") {
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      assessees: cur.assessees.filter((x) => x.id !== d.id),
    }));
    return NextResponse.json({ ok: true, store: next });
  }

  if (d.action === "upsert_eproceeding") {
    const rec: EProceedingRecord = {
      id: d.id?.trim() || `epr_${crypto.randomUUID().slice(0, 8)}`,
      clientId: d.clientId,
      clientName: d.clientName.trim().toUpperCase(),
      panMasked: maskPan(d.pan),
      section: d.section,
      din: d.din.trim().toUpperCase(),
      ay: d.ay.trim(),
      noticeDate: d.noticeDate.trim(),
      dueDate: d.dueDate.trim(),
      status: d.status,
      remarks: d.remarks.trim(),
      updatedAt: new Date().toISOString(),
    };
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      eProceedings: [rec, ...cur.eProceedings.filter((x) => x.id !== rec.id)].slice(0, 500),
    }));
    return NextResponse.json({ ok: true, eProceeding: rec, store: next });
  }

  if (d.action === "delete_eproceeding") {
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      eProceedings: cur.eProceedings.filter((x) => x.id !== d.id),
    }));
    return NextResponse.json({ ok: true, store: next });
  }

  if (d.action === "save_practice_setup") {
    const next = await mutateStoreLocked(d.tenantId, (cur) => ({
      ...cur,
      practiceSetup: {
        defaultYear: d.defaultYear,
        auditorFirm: d.auditorFirm.trim(),
        auditorMemNo: d.auditorMemNo.trim().toUpperCase(),
        auditorFrn: d.auditorFrn.trim().toUpperCase(),
        trpName: d.trpName.trim(),
        trpId: d.trpId.trim().toUpperCase(),
        officeEmail: d.officeEmail.trim(),
        officePhone: d.officePhone.trim(),
        updatedAt: new Date().toISOString(),
      },
    }));
    return NextResponse.json({ ok: true, store: next });
  }

  // Authenticated inter-module data transfer with SHA-256 receipt & tamper-evident audit log
  const entId = access.permissions.entityId || (UUID_RE.test(d.entityId) ? d.entityId : "");
  const vCountRes = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(vouchers)
    .where(
      entId
        ? and(eq(vouchers.tenant_id, d.tenantId), eq(vouchers.entity_id, entId), eq(vouchers.status, "POSTED"))
        : and(eq(vouchers.tenant_id, d.tenantId), eq(vouchers.status, "POSTED"))
    );
  const recordCount = Number(vCountRes[0]?.count || 0);
  const timestamp = new Date().toISOString();
  const payloadHash = crypto
    .createHash("sha256")
    .update(`${d.tenantId}|${entId}|${d.sourceModule}|${d.targetModule}|${recordCount}|${timestamp}|${user.id}`)
    .digest("hex");

  const receipt: DataTransferReceipt = {
    id: `tx_${crypto.randomUUID().slice(0, 8)}`,
    sourceModule: d.sourceModule,
    targetModule: d.targetModule,
    recordCount,
    checksumSha256: payloadHash.slice(0, 20),
    initiatedBy: user.email || user.id,
    transferredAt: timestamp,
    summary: `Authenticated sync ${d.sourceModule} → ${d.targetModule.toUpperCase()} (${recordCount} posted records)`,
  };

  const next = await mutateStoreLocked(d.tenantId, (cur) => ({
    ...cur,
    transfers: [receipt, ...cur.transfers].slice(0, 100),
  }));

  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    actorUserId: user.id,
    actorEmail: user.email,
    action: "AUTHENTICATED_MODULE_TRANSFER",
    resourceType: "COMPLIANCE_TRANSFER",
    resourceId: receipt.id,
    summary: receipt.summary,
    after: receipt as unknown as Record<string, unknown>,
  });

  return NextResponse.json({ ok: true, receipt, store: next }, { status: 201 });
}
