import { NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, entities } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { generateEpfoEsicNoticeReplyDraft, type PayrollNoticeForm } from "@/lib/payroll-statutory";

const uuidRx = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PayrollChallanRecord {
  id: string;
  authority: "EPFO" | "ESIC";
  monthKey: string;
  challanRef: string;
  amountPaid: number;
  paidDate: string;
  status: "PENDING" | "PAID" | "DELAYED";
  notes?: string;
}

export interface PayrollNoticeRecord {
  id: string;
  formType: PayrollNoticeForm;
  referenceNo: string;
  periodLabel: string;
  demandAmount: number;
  dueDate: string;
  status: "OPEN" | "REPLIED" | "CLOSED";
  replyDraft?: string;
  updatedAt: string;
}

interface PayrollPortalHubStore {
  challans: PayrollChallanRecord[];
  notices: PayrollNoticeRecord[];
}

function storeKey(tenantId: string, entityId: string) {
  return `payroll_portal_hub:${tenantId}:${entityId}`;
}

async function ensureKv() {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS erp_json_store (
      store_key TEXT PRIMARY KEY,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function readStore(tenantId: string, entityId: string): Promise<PayrollPortalHubStore> {
  await ensureKv();
  const res = await db.execute(
    sql`SELECT payload FROM erp_json_store WHERE store_key = ${storeKey(tenantId, entityId)} LIMIT 1`
  );
  const raw = (res.rows?.[0] as { payload?: Partial<PayrollPortalHubStore> } | undefined)?.payload;
  return {
    challans: Array.isArray(raw?.challans) ? raw.challans : [],
    notices: Array.isArray(raw?.notices) ? raw.notices : [],
  };
}

async function withLockedPayrollStore<T>(
  tenantId: string,
  entityId: string,
  fn: (store: PayrollPortalHubStore, save: (next: PayrollPortalHubStore) => Promise<void>) => Promise<T>
): Promise<T> {
  await ensureKv();
  const key = storeKey(tenantId, entityId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    const res = await tx.execute(
      sql`SELECT payload FROM erp_json_store WHERE store_key = ${key} LIMIT 1 FOR UPDATE`
    );
    const raw = (res.rows?.[0] as { payload?: Partial<PayrollPortalHubStore> } | undefined)?.payload;
    const store: PayrollPortalHubStore = {
      challans: Array.isArray(raw?.challans) ? raw.challans : [],
      notices: Array.isArray(raw?.notices) ? raw.notices : [],
    };
    const save = async (next: PayrollPortalHubStore) => {
      await tx.execute(sql`
        INSERT INTO erp_json_store (store_key, payload, updated_at)
        VALUES (${key}, ${JSON.stringify(next)}::jsonb, NOW())
        ON CONFLICT (store_key) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()
      `);
    };
    return fn(store, save);
  });
}

const challanSchema = z.object({
  id: z.string().max(80).optional(),
  authority: z.enum(["EPFO", "ESIC"]),
  monthKey: z.string().regex(/^\d{4}-\d{2}$/),
  challanRef: z.string().min(2).max(60),
  amountPaid: z.number().min(0),
  paidDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(["PENDING", "PAID", "DELAYED"]).default("PAID"),
  notes: z.string().max(240).optional().default(""),
});

const noticeSchema = z.object({
  id: z.string().max(80).optional(),
  formType: z.enum(["EPFO_7A", "EPFO_14B", "EPFO_7Q", "EPFO_ECR_MISMATCH", "ESIC_C18", "ESIC_C19", "ESIC_D18", "ESIC_INSPECTION"]),
  referenceNo: z.string().min(2).max(80),
  periodLabel: z.string().min(2).max(60),
  demandAmount: z.number().min(0).default(0),
  dueDate: z.string().max(20).optional().default(""),
  status: z.enum(["OPEN", "REPLIED", "CLOSED"]).default("OPEN"),
  replyDraft: z.string().max(12000).optional(),
});

export async function GET(request: Request) {
  try {
    const user = await requireSessionUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { searchParams } = new URL(request.url);
    const tenantId = searchParams.get("tenantId") || "";
    const entityId = searchParams.get("entityId") || "";
    if (!uuidRx.test(tenantId) || !uuidRx.test(entityId)) {
      return NextResponse.json({ error: "Valid tenantId and entityId required" }, { status: 400 });
    }
    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (access.permissions.entityId && access.permissions.entityId !== entityId) {
      return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
    }
    const [ent] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (!ent) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

    const store = await readStore(tenantId, entityId);
    return NextResponse.json({ ok: true, store });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed to load payroll portal hub" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireSessionUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    const tenantId = String(body?.tenantId || "");
    const entityId = String(body?.entityId || "");
    if (!uuidRx.test(tenantId) || !uuidRx.test(entityId)) {
      return NextResponse.json({ error: "Valid tenantId and entityId required" }, { status: 400 });
    }
    const access = await ensureTenantAccess(tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (access.permissions.entityId && access.permissions.entityId !== entityId) {
      return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
    }

    const action = String(body?.action || "");
    if (action.startsWith("DELETE_") && !access.permissions.canDelete && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "RBAC: delete permission denied" }, { status: 403 });
    }
    if (!action.startsWith("DELETE_") && action !== "DRAFT_NOTICE_REPLY" && !access.permissions.canCreate && !access.permissions.canPost && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "RBAC: write permission denied" }, { status: 403 });
    }

    const [ent] = await db
      .select({ id: entities.id, name: entities.name })
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (!ent) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

    if (action === "DRAFT_NOTICE_REPLY") {
      const draft = generateEpfoEsicNoticeReplyDraft({
        formType: String(body?.formType || "EPFO_7A") as PayrollNoticeForm,
        employerName: ent.name,
        establishmentCode: String(body?.establishmentCode || ""),
        referenceNo: String(body?.referenceNo || ""),
        periodLabel: String(body?.periodLabel || ""),
        demandAmount: Number.isFinite(Number(body?.demandAmount)) ? Math.max(0, Number(body.demandAmount)) : 0,
        factsNote: String(body?.factsNote || ""),
      });
      return NextResponse.json({ ok: true, draft });
    }

    const nowIso = new Date().toISOString();
    return await withLockedPayrollStore(tenantId, entityId, async (store, saveStore) => {
    if (action === "UPSERT_CHALLAN") {
      const parsed = challanSchema.safeParse(body?.challan);
      if (!parsed.success) return NextResponse.json({ error: "Invalid challan payload", issues: parsed.error.issues }, { status: 400 });
      const d = parsed.data;
      const id = d.id || `pch_${crypto.randomUUID().slice(0, 8)}`;
      const rec: PayrollChallanRecord = { ...d, id, challanRef: d.challanRef.trim().toUpperCase() };
      const idx = store.challans.findIndex((c) => c.id === id);
      if (idx >= 0) store.challans[idx] = rec;
      else store.challans.unshift(rec);
      store.challans = store.challans.slice(0, 200);
      await saveStore(store);
      return NextResponse.json({ ok: true, store });
    }

    if (action === "DELETE_CHALLAN") {
      const id = String(body?.id || "");
      store.challans = store.challans.filter((c) => c.id !== id);
      await saveStore(store);
      return NextResponse.json({ ok: true, store });
    }

    if (action === "UPSERT_NOTICE") {
      const parsed = noticeSchema.safeParse(body?.notice);
      if (!parsed.success) return NextResponse.json({ error: "Invalid notice payload", issues: parsed.error.issues }, { status: 400 });
      const d = parsed.data;
      const id = d.id || `pnt_${crypto.randomUUID().slice(0, 8)}`;
      const rec: PayrollNoticeRecord = { ...d, id, updatedAt: nowIso };
      const idx = store.notices.findIndex((n) => n.id === id);
      if (idx >= 0) store.notices[idx] = rec;
      else store.notices.unshift(rec);
      store.notices = store.notices.slice(0, 200);
      await saveStore(store);
      return NextResponse.json({ ok: true, store });
    }

    if (action === "DELETE_NOTICE") {
      const id = String(body?.id || "");
      store.notices = store.notices.filter((n) => n.id !== id);
      await saveStore(store);
      return NextResponse.json({ ok: true, store });
    }

    return NextResponse.json({ error: "Unsupported payroll portal hub action" }, { status: 400 });
    });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Operation failed" }, { status: 500 });
  }
}
