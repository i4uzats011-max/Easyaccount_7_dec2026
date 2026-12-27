import { NextResponse, connection } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, mlModelRegistry } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import {
  BASELINE_REGULATORY_PACKS,
  computeRulePackHash,
  type RegulatoryRulePack,
} from "@/lib/regulatory-rule-sync";

const RULE_SYNC_KEY = "regulatory_rule_sync_registry";

interface PendingRuleProposal {
  proposalId: string;
  domain: "INCOME_TAX" | "TDS_TCS" | "GST";
  notificationRef: string;
  effectiveFrom: string;
  proposedAt: string;
  proposedBy: string;
  diffs: Array<{ key: string; oldVal: string | number | null; newVal: string | number }>;
  customOverride: Record<string, string | number>;
}

interface StoredRegistry {
  packs: RegulatoryRulePack[];
  pendingProposals: PendingRuleProposal[];
  lastSyncedAt: string | null;
  bundleHash: string;
}

async function loadRegistry(tenantId: string): Promise<{ rowId: string | null; state: StoredRegistry }> {
  const [row] = await db
    .select()
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, `${RULE_SYNC_KEY}:${tenantId}`))
    .limit(1);

  if (row?.parameters_json) {
    try {
      const parsed = JSON.parse(row.parameters_json) as Partial<StoredRegistry>;
      const packs = Array.isArray(parsed.packs) && parsed.packs.length > 0 ? parsed.packs : BASELINE_REGULATORY_PACKS;
      return {
        rowId: row.id,
        state: {
          packs,
          pendingProposals: Array.isArray(parsed.pendingProposals) ? parsed.pendingProposals : [],
          lastSyncedAt: parsed.lastSyncedAt ?? null,
          bundleHash: computeRulePackHash(packs),
        },
      };
    } catch {
      // fall through
    }
  }
  return {
    rowId: row?.id ?? null,
    state: {
      packs: BASELINE_REGULATORY_PACKS,
      pendingProposals: [],
      lastSyncedAt: null,
      bundleHash: computeRulePackHash(BASELINE_REGULATORY_PACKS),
    },
  };
}

async function saveRegistry(tenantId: string, rowId: string | null, state: StoredRegistry) {
  const payload = JSON.stringify(state);
  if (rowId) {
    await db
      .update(mlModelRegistry)
      .set({ parameters_json: payload, samples_trained: state.packs.length, last_tuned_at: new Date() })
      .where(eq(mlModelRegistry.id, rowId));
  } else {
    await db.insert(mlModelRegistry).values({
      model_key: `${RULE_SYNC_KEY}:${tenantId}`,
      parameters_json: payload,
      samples_trained: state.packs.length,
      last_tuned_at: new Date(),
      tuning_window: "REGULATORY_RULES",
    });
  }
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId) return NextResponse.json({ error: "tenantId required" }, { status: 400 });

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const { state } = await loadRegistry(tenantId);
  return NextResponse.json({
    ok: true,
    ...state,
    note: "Rule updates never silently overwrite active tax rules — every change lands in pendingProposals with Old vs New diff awaiting explicit user confirmation.",
  });
}

const postSchema = z.object({
  tenantId: z.string().uuid(),
  action: z.enum(["propose", "approve", "reject"]).default("propose"),
  proposalId: z.string().optional(),
  domain: z.enum(["INCOME_TAX", "TDS_TCS", "GST"]).optional(),
  effectiveFrom: z.string().optional(),
  notificationRef: z.string().max(240).optional(),
  customOverride: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});

export async function POST(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const raw = await request.json().catch(() => null);
  const parsed = postSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || (!access.permissions.canPost && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json({ error: "Write permission required" }, { status: 403 });
  }
  if ((d.action === "approve" || d.action === "reject") && access.role !== "MASTER_ADMIN") {
    return NextResponse.json(
      { error: "Only Master Admin can approve or reject statutory regulatory rule pack changes." },
      { status: 403 }
    );
  }

  const { rowId, state } = await loadRegistry(d.tenantId);

  if (d.action === "propose") {
    if (!d.domain || !d.customOverride || Object.keys(d.customOverride).length === 0) {
      return NextResponse.json({ error: "domain and customOverride are required to propose a rule update" }, { status: 400 });
    }
    const targetPack = state.packs.find((p) => p.domain === d.domain);
    const diffs = Object.entries(d.customOverride).map(([key, newVal]) => ({
      key,
      oldVal: targetPack?.keyRules[key] ?? null,
      newVal,
    }));
    const proposal: PendingRuleProposal = {
      proposalId: `prop-${Date.now()}`,
      domain: d.domain,
      notificationRef: d.notificationRef || `Manual / Notification Update (${new Date().toISOString().slice(0, 10)})`,
      effectiveFrom: d.effectiveFrom || new Date().toISOString().slice(0, 10),
      proposedAt: new Date().toISOString(),
      proposedBy: user.email || user.id,
      diffs,
      customOverride: d.customOverride,
    };
    state.pendingProposals = [proposal, ...state.pendingProposals];
    await saveRegistry(d.tenantId, rowId, state);
    return NextResponse.json({ ok: true, status: "AWAITING_USER_CONFIRMATION", proposal, ...state });
  }

  if (!d.proposalId) {
    return NextResponse.json({ error: "proposalId required for approve/reject" }, { status: 400 });
  }
  const idx = state.pendingProposals.findIndex((p) => p.proposalId === d.proposalId);
  if (idx === -1) return NextResponse.json({ error: "Pending proposal not found" }, { status: 404 });

  const [proposal] = state.pendingProposals.splice(idx, 1);

  if (d.action === "reject") {
    await saveRegistry(d.tenantId, rowId, state);
    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      actorUserId: user.id,
      actorEmail: user.email,
      action: "REGULATORY_PROPOSAL_REJECTED",
      resourceType: "RULE_PACK",
      resourceId: proposal.proposalId,
      summary: `Rejected proposed ${proposal.domain} rule update (${proposal.notificationRef})`,
    });
    return NextResponse.json({ ok: true, status: "REJECTED", ...state });
  }

  // action === "approve" — explicitly confirmed by user!
  state.packs = state.packs.map((p) =>
    p.domain === proposal.domain
      ? {
          ...p,
          version: `${p.domain}-${proposal.effectiveFrom}`,
          effectiveFrom: proposal.effectiveFrom,
          notificationRef: proposal.notificationRef,
          keyRules: { ...p.keyRules, ...proposal.customOverride },
        }
      : p
  );
  state.lastSyncedAt = new Date().toISOString();
  state.bundleHash = computeRulePackHash(state.packs);
  await saveRegistry(d.tenantId, rowId, state);

  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    actorUserId: user.id,
    actorEmail: user.email,
    action: "REGULATORY_PROPOSAL_APPROVED",
    resourceType: "RULE_PACK",
    resourceId: proposal.proposalId,
    summary: `User confirmed & applied ${proposal.domain} update (${proposal.notificationRef}) eff. ${proposal.effectiveFrom}`,
    before: Object.fromEntries(proposal.diffs.map((x) => [x.key, x.oldVal])),
    after: Object.fromEntries(proposal.diffs.map((x) => [x.key, x.newVal])),
  });

  return NextResponse.json({ ok: true, status: "APPROVED_AND_APPLIED", ...state });
}
