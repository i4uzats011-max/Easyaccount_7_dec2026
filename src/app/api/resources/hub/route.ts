import { NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, entities } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { emptyResourceHubStore, type ResourceHubStore } from "@/lib/resource-management";

const uuidRx = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function hubKey(tenantId: string, entityId: string) {
  return `resource_hub:${tenantId}:${entityId}`;
}

async function ensureKvTable() {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS erp_json_store (
      store_key TEXT PRIMARY KEY,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

async function readStore(tenantId: string, entityId: string): Promise<ResourceHubStore> {
  await ensureKvTable();
  const res = await db.execute(
    sql`SELECT payload FROM erp_json_store WHERE store_key = ${hubKey(tenantId, entityId)} LIMIT 1`
  );
  const row = (res.rows?.[0] as { payload?: Partial<ResourceHubStore> } | undefined)?.payload;
  return {
    resources: Array.isArray(row?.resources) ? row.resources : [],
    allocations: Array.isArray(row?.allocations) ? row.allocations : [],
  };
}

async function withLockedResourceStore<T>(
  tenantId: string,
  entityId: string,
  fn: (store: ResourceHubStore, save: (next: ResourceHubStore) => Promise<void>) => Promise<T>
): Promise<T> {
  await ensureKvTable();
  const key = hubKey(tenantId, entityId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    const res = await tx.execute(
      sql`SELECT payload FROM erp_json_store WHERE store_key = ${key} LIMIT 1 FOR UPDATE`
    );
    const row = (res.rows?.[0] as { payload?: Partial<ResourceHubStore> } | undefined)?.payload;
    const store: ResourceHubStore = {
      resources: Array.isArray(row?.resources) ? row.resources : [],
      allocations: Array.isArray(row?.allocations) ? row.allocations : [],
    };
    const save = async (next: ResourceHubStore) => {
      const serialized = JSON.stringify(next);
      await tx.execute(sql`
        INSERT INTO erp_json_store (store_key, payload, updated_at)
        VALUES (${key}, ${serialized}::jsonb, NOW())
        ON CONFLICT (store_key) DO UPDATE SET payload = EXCLUDED.payload, updated_at = NOW()
      `);
    };
    return fn(store, save);
  });
}

const resourceSchema = z.object({
  id: z.string().min(1).max(80).optional(),
  code: z.string().min(1).max(40),
  name: z.string().min(2).max(160),
  category: z.enum(["MACHINERY", "VEHICLE", "IT_EQUIPMENT", "FACILITY", "TOOLING", "MANPOWER"]),
  department: z.string().max(80).optional().default("Operations"),
  custodian: z.string().max(120).optional().default(""),
  location: z.string().max(120).optional().default(""),
  unitLabel: z.string().max(24).optional().default("HRS"),
  capacityPerDay: z.number().min(0).max(10000).optional().default(8),
  hourlyRateInr: z.number().min(0).max(10000000).optional().default(0),
  status: z.enum(["AVAILABLE", "IN_USE", "MAINTENANCE", "RETIRED"]).optional().default("AVAILABLE"),
  nextMaintenanceDate: z.string().max(20).optional().default(""),
  notes: z.string().max(500).optional().default(""),
});

const allocSchema = z.object({
  id: z.string().min(1).max(80).optional(),
  resourceId: z.string().min(1).max(80),
  projectOrCostCenter: z.string().min(2).max(160),
  assignedTo: z.string().max(120).optional().default(""),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  allocatedUnits: z.number().min(0.01).max(100000),
  rateInr: z.number().min(0).max(10000000),
  status: z.enum(["PLANNED", "ACTIVE", "COMPLETED", "CANCELLED"]).optional().default("ACTIVE"),
  notes: z.string().max(500).optional().default(""),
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
    console.error("[resources GET error]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed to load resources" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireSessionUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON payload" }, { status: 400 });
    }
    const tenantId = String(body.tenantId || "");
    const entityId = String(body.entityId || "");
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
    if (!action.startsWith("DELETE_") && !access.permissions.canCreate && !access.permissions.canPost && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "RBAC: write permission denied" }, { status: 403 });
    }

    const [ent] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
      .limit(1);
    if (!ent) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

    const nowIso = new Date().toISOString();
    return await withLockedResourceStore(tenantId, entityId, async (rawStore, saveStore) => {
    const store = rawStore ?? emptyResourceHubStore();

    if (action === "UPSERT_RESOURCE") {
      const parsed = resourceSchema.safeParse(body?.resource);
      if (!parsed.success) {
        return NextResponse.json({ error: "Invalid resource payload", issues: parsed.error.issues }, { status: 400 });
      }
      const d = parsed.data;
      const id = d.id || `res_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const rec = {
        ...d,
        id,
        code: d.code.trim().toUpperCase(),
        name: d.name.trim(),
        updatedAt: nowIso,
      };
      const idx = store.resources.findIndex((r) => r.id === id);
      if (idx >= 0) store.resources[idx] = rec;
      else store.resources.unshift(rec);
      await saveStore(store);
      return NextResponse.json({ ok: true, store, resource: rec });
    }

    if (action === "DELETE_RESOURCE") {
      const id = String(body?.id || "");
      store.resources = store.resources.filter((r) => r.id !== id);
      store.allocations = store.allocations.filter((a) => a.resourceId !== id);
      await saveStore(store);
      return NextResponse.json({ ok: true, store });
    }

    if (action === "UPSERT_ALLOCATION") {
      const parsed = allocSchema.safeParse(body?.allocation);
      if (!parsed.success) {
        return NextResponse.json({ error: "Invalid allocation payload", issues: parsed.error.issues }, { status: 400 });
      }
      const d = parsed.data;
      if (d.endDate < d.startDate) {
        return NextResponse.json({ error: "End date must be on or after start date" }, { status: 400 });
      }
      const existsRes = store.resources.some((r) => r.id === d.resourceId);
      if (!existsRes) return NextResponse.json({ error: "Referenced resource not found" }, { status: 404 });
      const id = d.id || `alc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      const rec = {
        ...d,
        id,
        totalEstimatedCost: Number((d.allocatedUnits * d.rateInr).toFixed(2)),
        createdAt: nowIso,
      };
      const idx = store.allocations.findIndex((a) => a.id === id);
      if (idx >= 0) store.allocations[idx] = rec;
      else store.allocations.unshift(rec);
      await saveStore(store);
      return NextResponse.json({ ok: true, store, allocation: rec });
    }

    if (action === "DELETE_ALLOCATION") {
      const id = String(body?.id || "");
      store.allocations = store.allocations.filter((a) => a.id !== id);
      await saveStore(store);
      return NextResponse.json({ ok: true, store });
    }

    return NextResponse.json({ error: "Unsupported resource action" }, { status: 400 });
    });
  } catch (err) {
    console.error("[resources POST error]", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Resource update failed" }, { status: 500 });
  }
}
