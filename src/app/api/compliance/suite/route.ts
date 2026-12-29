import crypto from "node:crypto";
import { NextResponse, connection } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, mlModelRegistry, vouchers } from "@/db";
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
  type RocFilingRecord,
} from "@/lib/compliance-suite";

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
}

function emptyStore(): ComplianceSuiteStore {
  return {
    profile: DEFAULT_COMPLIANCE_PROFILE,
    rocFilings: [],
    cmaSnapshots: [],
    transfers: [],
    tasks: [],
  };
}

async function loadStore(tenantId: string): Promise<ComplianceSuiteStore> {
  const [row] = await db
    .select({ jsonb: mlModelRegistry.parameters_jsonb })
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, storeKey(tenantId)))
    .limit(1);
  if (!row?.jsonb || typeof row.jsonb !== "object") return emptyStore();
  const raw = row.jsonb as Partial<ComplianceSuiteStore>;
  return {
    profile: raw.profile?.mode ? raw.profile : DEFAULT_COMPLIANCE_PROFILE,
    rocFilings: Array.isArray(raw.rocFilings) ? raw.rocFilings : [],
    cmaSnapshots: Array.isArray(raw.cmaSnapshots) ? raw.cmaSnapshots : [],
    transfers: Array.isArray(raw.transfers) ? raw.transfers : [],
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
  };
}

async function mutateStoreLocked(
  tenantId: string,
  fn: (cur: ComplianceSuiteStore) => ComplianceSuiteStore
): Promise<ComplianceSuiteStore> {
  const key = storeKey(tenantId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    const [row] = await tx.select().from(mlModelRegistry).where(eq(mlModelRegistry.model_key, key)).limit(1);
    const raw = (row?.parameters_jsonb && typeof row.parameters_jsonb === "object"
      ? row.parameters_jsonb
      : {}) as Partial<ComplianceSuiteStore>;
    const cur: ComplianceSuiteStore = {
      profile: raw.profile?.mode ? raw.profile : DEFAULT_COMPLIANCE_PROFILE,
      rocFilings: Array.isArray(raw.rocFilings) ? raw.rocFilings : [],
      cmaSnapshots: Array.isArray(raw.cmaSnapshots) ? raw.cmaSnapshots : [],
      transfers: Array.isArray(raw.transfers) ? raw.transfers : [],
      tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
    };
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

  return NextResponse.json({
    ok: true,
    store,
    sft,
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
