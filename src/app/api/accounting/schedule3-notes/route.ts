import { NextResponse, connection } from "next/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import {
  ensureSchedule3MappingTables,
  generateSchedule3BalanceSheetAndNotes,
} from "@/lib/schedule3-notes-ml";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create_heading"),
    tenantId: z.string().uuid(),
    entityId: z.string().uuid().nullable().optional(),
    fyLabel: z.string().min(4).max(16),
    sectionType: z.enum(["EQUITY_LIAB", "ASSETS", "PNL_INCOME", "PNL_EXPENSE"]),
    noteNo: z.number().int().min(1).max(99).default(15),
    headingName: z.string().min(2).max(120),
    displayOrder: z.number().int().min(0).max(9999).default(100),
  }),
  z.object({
    action: z.literal("delete_heading"),
    tenantId: z.string().uuid(),
    headingId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("map_ledger"),
    tenantId: z.string().uuid(),
    entityId: z.string().uuid().nullable().optional(),
    fyLabel: z.string().min(4).max(16),
    accountId: z.string().uuid(),
    headingId: z.string().uuid().nullable().optional(),
    statementSide: z.enum(["", "ASSET", "LIABILITY", "EQUITY", "PNL_INCOME", "PNL_EXPENSE"]).default(""),
    noteRemark: z.string().max(300).default(""),
  }),
  z.object({
    action: z.literal("unmap_ledger"),
    tenantId: z.string().uuid(),
    entityId: z.string().uuid().nullable().optional(),
    fyLabel: z.string().min(4).max(16),
    accountId: z.string().uuid(),
  }),
  z.object({
    action: z.literal("clone_from_prev_fy"),
    tenantId: z.string().uuid(),
    entityId: z.string().uuid().nullable().optional(),
    sourceFy: z.string().min(4).max(16),
    targetFy: z.string().min(4).max(16),
  }),
]);

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const reqEntityId = url.searchParams.get("entityId");
  if (reqEntityId && reqEntityId !== "ALL" && !UUID_RE.test(reqEntityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }
  if (access.permissions.entityId && reqEntityId && reqEntityId !== "ALL" && access.permissions.entityId !== reqEntityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  const framework = url.searchParams.get("framework") === "IND_AS" ? "IND_AS" : "AS";
  const result = await generateSchedule3BalanceSheetAndNotes({
    tenantId,
    entityId: access.permissions.entityId || reqEntityId,
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
    framework,
    fyLabel: url.searchParams.get("fyLabel"),
  });

  return NextResponse.json(result);
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (d.action === "delete_heading" && !access.permissions.canDelete && access.role !== "MASTER_ADMIN") {
    return NextResponse.json({ error: "RBAC: delete heading permission denied" }, { status: 403 });
  }
  if (d.action !== "delete_heading" && !access.permissions.canCreate) {
    return NextResponse.json({ error: "RBAC: Schedule III note editing permission denied" }, { status: 403 });
  }

  const branchEntityId = access.permissions.entityId;
  const scopedReqEntityId = "entityId" in d ? (d.entityId ?? null) : null;
  if (scopedReqEntityId) {
    const entCheck = await db.execute(sql`
      SELECT id FROM entities WHERE id = ${scopedReqEntityId}::uuid AND tenant_id = ${d.tenantId}::uuid LIMIT 1
    `);
    if (!entCheck.rows || entCheck.rows.length === 0) {
      return NextResponse.json({ error: "Entity not found in tenant" }, { status: 404 });
    }
  }
  await ensureSchedule3MappingTables();

  if (d.action === "create_heading") {
    const eid = d.entityId ?? null;
    if (branchEntityId && eid !== branchEntityId) {
      return NextResponse.json({ error: "RBAC: branch users can only manage headings for their assigned branch" }, { status: 403 });
    }
    const inserted = await db.execute(sql`
      INSERT INTO bs_presentation_headings (tenant_id, entity_id, fy_label, section_type, note_no, heading_name, display_order)
      VALUES (${d.tenantId}::uuid, ${eid}::uuid, ${d.fyLabel}, ${d.sectionType}, ${d.noteNo}, ${d.headingName.trim()}, ${d.displayOrder})
      RETURNING id, fy_label, section_type, note_no, heading_name, display_order
    `);
    return NextResponse.json({ ok: true, heading: inserted.rows?.[0] ?? null });
  }

  if (d.action === "delete_heading") {
    if (branchEntityId) {
      const hCheck = await db.execute(sql`
        SELECT id FROM bs_presentation_headings
        WHERE id = ${d.headingId}::uuid AND tenant_id = ${d.tenantId}::uuid AND entity_id = ${branchEntityId}::uuid
        LIMIT 1
      `);
      if (!hCheck.rows || hCheck.rows.length === 0) {
        return NextResponse.json({ error: "RBAC: heading not found in your assigned branch" }, { status: 403 });
      }
    }
    await db.execute(sql`
      DELETE FROM bs_presentation_headings
      WHERE id = ${d.headingId}::uuid AND tenant_id = ${d.tenantId}::uuid
        ${branchEntityId ? sql`AND entity_id = ${branchEntityId}::uuid` : sql``}
    `);
    return NextResponse.json({ ok: true });
  }

  if (d.action === "map_ledger") {
    const eid = d.entityId ?? null;
    if (branchEntityId && eid !== branchEntityId) {
      return NextResponse.json({ error: "RBAC: branch users can only map ledgers for their assigned branch" }, { status: 403 });
    }
    const accCheck = await db.execute(sql`
      SELECT id, entity_id FROM chart_of_accounts
      WHERE id = ${d.accountId}::uuid AND tenant_id = ${d.tenantId}::uuid
        ${branchEntityId ? sql`AND entity_id = ${branchEntityId}::uuid` : sql``}
      LIMIT 1
    `);
    if (!accCheck.rows || accCheck.rows.length === 0) {
      return NextResponse.json({ error: "Account not found in tenant/branch" }, { status: 404 });
    }
    if (d.headingId) {
      const headCheck = await db.execute(sql`
        SELECT id FROM bs_presentation_headings
        WHERE id = ${d.headingId}::uuid AND tenant_id = ${d.tenantId}::uuid
          ${branchEntityId ? sql`AND (entity_id IS NULL OR entity_id = ${branchEntityId}::uuid)` : sql``}
        LIMIT 1
      `);
      if (!headCheck.rows || headCheck.rows.length === 0) {
        return NextResponse.json({ error: "Heading not found in tenant/branch" }, { status: 404 });
      }
    }
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        DELETE FROM bs_ledger_mappings
        WHERE tenant_id = ${d.tenantId}::uuid
          AND fy_label = ${d.fyLabel}
          AND account_id = ${d.accountId}::uuid
          AND (entity_id IS NOT DISTINCT FROM ${eid}::uuid)
      `);
      if (d.headingId || d.statementSide || d.noteRemark.trim()) {
        await tx.execute(sql`
          INSERT INTO bs_ledger_mappings (tenant_id, entity_id, fy_label, account_id, heading_id, statement_side, note_remark, updated_at)
          VALUES (${d.tenantId}::uuid, ${eid}::uuid, ${d.fyLabel}, ${d.accountId}::uuid, ${d.headingId ?? null}::uuid, ${d.statementSide}, ${d.noteRemark}, now())
        `);
      }
    });
    return NextResponse.json({ ok: true });
  }

  if (d.action === "unmap_ledger") {
    const eid = d.entityId ?? null;
    if (branchEntityId && eid !== branchEntityId) {
      return NextResponse.json({ error: "RBAC: branch users can only unmap ledgers for their assigned branch" }, { status: 403 });
    }
    await db.execute(sql`
      DELETE FROM bs_ledger_mappings
      WHERE tenant_id = ${d.tenantId}::uuid
        AND fy_label = ${d.fyLabel}
        AND account_id = ${d.accountId}::uuid
        AND (entity_id IS NOT DISTINCT FROM ${eid}::uuid)
    `);
    return NextResponse.json({ ok: true });
  }

  if (d.action === "clone_from_prev_fy") {
    const eid = d.entityId ?? null;
    if (branchEntityId && eid !== branchEntityId) {
      return NextResponse.json({ error: "RBAC: branch users can only clone headings for their assigned branch" }, { status: 403 });
    }
    const { clonedHeadings, clonedMappings } = await db.transaction(async (tx) => {
      const [srcHeads, existingTargetHeads] = await Promise.all([
        tx.execute(sql`
          SELECT id, section_type, note_no, heading_name, display_order
          FROM bs_presentation_headings
          WHERE tenant_id = ${d.tenantId}::uuid
            AND fy_label = ${d.sourceFy}
            AND (entity_id IS NOT DISTINCT FROM ${eid}::uuid)
        `),
        tx.execute(sql`
          SELECT id, section_type, note_no, heading_name
          FROM bs_presentation_headings
          WHERE tenant_id = ${d.tenantId}::uuid
            AND fy_label = ${d.targetFy}
            AND (entity_id IS NOT DISTINCT FROM ${eid}::uuid)
        `),
      ]);
      const existingByKey = new Map<string, string>();
      for (const eh of (existingTargetHeads.rows ?? []) as Array<Record<string, unknown>>) {
        existingByKey.set(
          `${String(eh.section_type)}::${Number(eh.note_no)}::${String(eh.heading_name).trim().toLowerCase()}`,
          String(eh.id)
        );
      }
      const idMap = new Map<string, string>();
      let insertedHeadsCount = 0;
      for (const h of (srcHeads.rows ?? []) as Array<Record<string, unknown>>) {
        const key = `${String(h.section_type)}::${Number(h.note_no)}::${String(h.heading_name).trim().toLowerCase()}`;
        const reuseId = existingByKey.get(key);
        if (reuseId) {
          idMap.set(String(h.id), reuseId);
          continue;
        }
        const ins = await tx.execute(sql`
          INSERT INTO bs_presentation_headings (tenant_id, entity_id, fy_label, section_type, note_no, heading_name, display_order)
          VALUES (${d.tenantId}::uuid, ${eid}::uuid, ${d.targetFy}, ${String(h.section_type)}, ${Number(h.note_no)}, ${String(h.heading_name)}, ${Number(h.display_order)})
          RETURNING id
        `);
        const newId = (ins.rows?.[0] as Record<string, unknown> | undefined)?.id;
        if (newId) {
          idMap.set(String(h.id), String(newId));
          existingByKey.set(key, String(newId));
          insertedHeadsCount += 1;
        }
      }
      const srcMaps = await tx.execute(sql`
        SELECT account_id, heading_id, statement_side, note_remark
        FROM bs_ledger_mappings
        WHERE tenant_id = ${d.tenantId}::uuid
          AND fy_label = ${d.sourceFy}
          AND (entity_id IS NOT DISTINCT FROM ${eid}::uuid)
      `);
      let count = 0;
      for (const m of (srcMaps.rows ?? []) as Array<Record<string, unknown>>) {
        const newHid = m.heading_id ? idMap.get(String(m.heading_id)) ?? null : null;
        await tx.execute(sql`
          DELETE FROM bs_ledger_mappings
          WHERE tenant_id = ${d.tenantId}::uuid
            AND fy_label = ${d.targetFy}
            AND account_id = ${String(m.account_id)}::uuid
            AND (entity_id IS NOT DISTINCT FROM ${eid}::uuid)
        `);
        await tx.execute(sql`
          INSERT INTO bs_ledger_mappings (tenant_id, entity_id, fy_label, account_id, heading_id, statement_side, note_remark, updated_at)
          VALUES (${d.tenantId}::uuid, ${eid}::uuid, ${d.targetFy}, ${String(m.account_id)}::uuid, ${newHid}::uuid, ${String(m.statement_side || "")}, ${String(m.note_remark || "")}, now())
        `);
        count += 1;
      }
      return { clonedHeadings: insertedHeadsCount, clonedMappings: count };
    });
    return NextResponse.json({ ok: true, clonedHeadings, clonedMappings });
  }

  return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
}
