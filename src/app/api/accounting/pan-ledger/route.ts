import { NextResponse, connection } from "next/server";
import { z } from "zod";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import {
  applySameGstinNameMatches,
  computePanConsolidatedPartyLedgers,
  getPanPartyLedgerStatement,
  previewSameGstinNameMatches,
  standardizePanPartyName,
} from "@/lib/pan-party-consolidation";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const standardizeSchema = z.object({
  action: z.literal("standardize_name"),
  tenantId: z.string().uuid(),
  pan: z.string().max(16).optional().default(""),
  groupKey: z.string().max(200).optional().default(""),
  canonicalName: z.string().min(2).max(160),
  aliasNames: z.array(z.string().max(160)).optional().default([]),
  entityIds: z.array(z.string().uuid()).optional(),
});

const matchSameGstinSchema = z.object({
  action: z.literal("match_same_gstin_names"),
  tenantId: z.string().uuid(),
  gstins: z.array(z.string().min(15).max(15)).min(1).max(200),
  overrides: z.record(z.string(), z.string().min(2).max(160)).optional(),
  entityIds: z.array(z.string().uuid()).optional(),
  apply: z.boolean().optional().default(false),
});

const postSchema = z.discriminatedUnion("action", [
  standardizeSchema,
  matchSameGstinSchema,
]);

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  const reqEntityIdPre = url.searchParams.get("entityId");
  if (reqEntityIdPre && reqEntityIdPre !== "ALL" && !UUID_RE.test(reqEntityIdPre)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const pan = url.searchParams.get("pan") || "";
  const groupKey = url.searchParams.get("groupKey") || "";
  const partyName = url.searchParams.get("partyName") || "";
  const reqEntityId = url.searchParams.get("entityId");
  if (access.permissions.entityId && reqEntityId && reqEntityId !== "ALL" && access.permissions.entityId !== reqEntityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }
  const entityId = access.permissions.entityId || reqEntityId;
  const mode = url.searchParams.get("mode") || "summary";

  if (mode === "gstin_match_preview") {
    const scopeIds = entityId && entityId !== "ALL" ? [entityId] : undefined;
    const preview = await previewSameGstinNameMatches(tenantId, { entityIds: scopeIds });
    return NextResponse.json({ ok: true, ...preview });
  }

  if (mode === "statement" || pan || groupKey || partyName) {
    const gstinFilter = url.searchParams.get("gstin") || undefined;
    const statement = await getPanPartyLedgerStatement(tenantId, {
      pan: pan || undefined,
      groupKey: groupKey || undefined,
      partyName: partyName || undefined,
      gstin: gstinFilter,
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
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || (!access.permissions.canPost && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json({ error: "RBAC: permission denied to standardize names" }, { status: 403 });
  }
  if (access.permissions.entityId) {
    return NextResponse.json(
      { error: "RBAC: cross-subsidiary party name standardization requires workspace-wide access." },
      { status: 403 }
    );
  }

  if (d.action === "match_same_gstin_names") {
    try {
      if (!d.apply) {
        const preview = await previewSameGstinNameMatches(d.tenantId, { entityIds: d.entityIds });
        const wanted = new Set(d.gstins.map((g) => g.trim().toUpperCase()));
        return NextResponse.json({
          ok: true,
          dryRun: true,
          safeClusters: preview.safeClusters.filter((c) => wanted.has(c.gstin)),
          collisionClusters: preview.collisionClusters.filter((c) => wanted.has(c.gstin)),
        });
      }
      const result = await applySameGstinNameMatches(d.tenantId, {
        gstins: d.gstins,
        overrides: d.overrides,
        entityIds: d.entityIds,
      });
      await appendTamperEvidentAuditLog({
        tenantId: d.tenantId,
        actorUserId: user.id,
        actorEmail: user.email || undefined,
        action: "SAME_GSTIN_NAMES_STANDARDIZED",
        resourceType: "GSTIN_CLUSTER_BATCH",
        resourceId: `${result.totals.gstinsApplied}_gstins`,
        summary: `Matched ${result.totals.gstinsApplied} safe GSTIN cluster(s) across subsidiaries (${result.totals.updatedVouchers} vch, ${result.totals.updatedPartyProfiles} profiles, ${result.skippedCollisions.length} collision(s) protected)`,
        before: { requestedGstins: d.gstins.slice(0, 50) },
        after: { totals: result.totals, skippedCollisions: result.skippedCollisions.slice(0, 30) },
      });
      return NextResponse.json(result);
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Same-GSTIN standardization failed" },
        { status: 400 }
      );
    }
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
