import { NextResponse, connection } from "next/server";
import { z } from "zod";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import {
  computePanConsolidatedPartyLedgers,
  getPanPartyLedgerStatement,
  standardizePanPartyName,
} from "@/lib/pan-party-consolidation";

const standardizeSchema = z.object({
  action: z.literal("standardize_name"),
  tenantId: z.string().uuid(),
  pan: z.string().max(16).optional().default(""),
  groupKey: z.string().max(200).optional().default(""),
  canonicalName: z.string().min(2).max(160),
  aliasNames: z.array(z.string().max(160)).optional().default([]),
  entityIds: z.array(z.string().uuid()).optional(),
});

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId) return NextResponse.json({ error: "tenantId required" }, { status: 400 });

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const pan = url.searchParams.get("pan") || "";
  const groupKey = url.searchParams.get("groupKey") || "";
  const partyName = url.searchParams.get("partyName") || "";
  const entityId = url.searchParams.get("entityId");
  const mode = url.searchParams.get("mode") || "summary";

  if (mode === "statement" || pan || groupKey || partyName) {
    const statement = await getPanPartyLedgerStatement(tenantId, {
      pan: pan || undefined,
      groupKey: groupKey || undefined,
      partyName: partyName || undefined,
      entityId: entityId && entityId !== "ALL" ? entityId : null,
    });
    if (!statement) {
      return NextResponse.json({ error: "Party / PAN ledger not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, statement });
  }

  const search = url.searchParams.get("search") || "";
  const onlyMultiSubsidiary = url.searchParams.get("onlyMultiSubsidiary") === "true";
  const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get("limit") || "200") || 200));

  const consolidation = await computePanConsolidatedPartyLedgers(tenantId, {
    search,
    onlyMultiSubsidiary,
    entityId: entityId && entityId !== "ALL" ? entityId : null,
    limit,
  });

  return NextResponse.json({ ok: true, ...consolidation });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = standardizeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || (!access.permissions.canPost && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json({ error: "RBAC: permission denied to standardize names" }, { status: 403 });
  }

  try {
    const result = await standardizePanPartyName(d.tenantId, {
      pan: d.pan,
      groupKey: d.groupKey,
      canonicalName: d.canonicalName,
      aliasNames: d.aliasNames,
      entityIds: d.entityIds,
    });
    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      actorUserId: user.id,
      actorEmail: user.email || undefined,
      action: "PARTY_NAME_STANDARDIZED",
      resourceType: "PARTY_GROUP",
      resourceId: d.pan || d.groupKey || d.canonicalName,
      summary: `Standardized ${d.aliasNames.length} alias(es) -> "${d.canonicalName}" (PAN: ${d.pan || "N/A"})`,
      before: { aliases: d.aliasNames.slice(0, 20) },
      after: { canonicalName: d.canonicalName },
    });
    return NextResponse.json(result);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Standardization failed" },
      { status: 400 }
    );
  }
}
