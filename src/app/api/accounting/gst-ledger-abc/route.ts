import { NextResponse, connection } from "next/server";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { chartOfAccounts, db, entities } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import {
  autoSelectGstLedgerABC,
  classifyGstLedgerABC,
  type GstAutoSelectPurpose,
  type GstBucketA,
  type GstHeadB,
} from "@/lib/gst-ledger-normalizer";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const applySchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid().optional().nullable(),
  includeAmbiguous: z.boolean().optional().default(false),
  overrideBuckets: z.record(z.string(), z.enum(["GST Liability", "GST Credit"])).optional(),
  renameNames: z.boolean().optional().default(true),
});

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = (url.searchParams.get("tenantId") || "").trim();
  if (!tenantId || !UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }
  const reqEntityId = (url.searchParams.get("entityId") || "").trim();
  if (reqEntityId && reqEntityId.toUpperCase() !== "ALL" && !UUID_RE.test(reqEntityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const branchEntityId = access.permissions.entityId;
  if (branchEntityId && reqEntityId && reqEntityId.toUpperCase() !== "ALL" && reqEntityId !== branchEntityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  const effectiveEntityId =
    branchEntityId || (reqEntityId && reqEntityId.toUpperCase() !== "ALL" ? reqEntityId : null);

  await ensureErpSchemaReady();

  const conds = [eq(chartOfAccounts.tenant_id, tenantId)];
  if (effectiveEntityId) conds.push(eq(chartOfAccounts.entity_id, effectiveEntityId));

  const [accRows, entRows] = await Promise.all([
    db
      .select({
        id: chartOfAccounts.id,
        entity_id: chartOfAccounts.entity_id,
        gl_code: chartOfAccounts.gl_code,
        name: chartOfAccounts.name,
        tally_original_name: chartOfAccounts.tally_original_name,
        account_group: chartOfAccounts.account_group,
        sub_group: chartOfAccounts.sub_group,
        parent_group_name: chartOfAccounts.parent_group_name,
        gst_applicable: chartOfAccounts.gst_applicable,
        gst_duty_head: chartOfAccounts.gst_duty_head,
        gst_rate: chartOfAccounts.gst_rate,
      })
      .from(chartOfAccounts)
      .where(and(...conds)),
    db.select({ id: entities.id, company_code: entities.company_code, name: entities.name }).from(entities).where(eq(entities.tenant_id, tenantId)),
  ]);

  const entCodeById = new Map(entRows.map((e) => [e.id, e.company_code]));

  // Optional auto-select test query (?purpose=GSTR1&head=CGST&rate=9)
  const testPurpose = (url.searchParams.get("purpose") || "").toUpperCase() as GstAutoSelectPurpose;
  const testHead = (url.searchParams.get("head") || "").toUpperCase() as GstHeadB;
  const testRateRaw = url.searchParams.get("rate");
  const testRate = testRateRaw !== null && testRateRaw !== "" ? Number(testRateRaw) : null;

  let autoSelectTest = null;
  if (
    ["GSTR1", "SALES", "OUTPUT", "GSTR2A", "GSTR2B", "PURCHASE", "IMPORT", "INPUT", "RCM_LIABILITY", "RCM_CREDIT"].includes(testPurpose) &&
    ["CGST", "SGST", "UTGST", "IGST", "CESS"].includes(testHead)
  ) {
    const sel = autoSelectGstLedgerABC(accRows, {
      purpose: testPurpose,
      head: testHead,
      ratePct: testRate,
      entityId: effectiveEntityId,
    });
    autoSelectTest = {
      purpose: testPurpose,
      head: testHead,
      ratePct: testRate,
      expectedCanonical: sel.expectedCanonical,
      score: sel.score,
      matched: sel.ledger
        ? {
            id: sel.ledger.id,
            name: sel.ledger.name,
            tallyOriginalName: sel.ledger.tally_original_name || sel.ledger.name,
            entityCode: sel.ledger.entity_id ? entCodeById.get(sel.ledger.entity_id) || "" : "",
            canonicalName: sel.classification?.canonicalName || "",
          }
        : null,
    };
  }

  const classified = accRows
    .map((a) => {
      const cls = classifyGstLedgerABC(a);
      return {
        id: a.id,
        entityId: a.entity_id,
        entityCode: a.entity_id ? entCodeById.get(a.entity_id) || "" : "",
        glCode: a.gl_code,
        currentName: a.name,
        tallyOriginalName: a.tally_original_name || a.name,
        subGroup: a.sub_group,
        ...cls,
        alreadyStandard: cls.isGstTaxLedger && a.name.trim() === cls.canonicalName,
      };
    })
    .filter((r) => r.isGstTaxLedger)
    .sort((a, b) => (a.bucketA || "").localeCompare(b.bucketA || "") || (a.headB || "").localeCompare(b.headB || "") || (a.rateNum ?? 99) - (b.rateNum ?? 99) || a.currentName.localeCompare(b.currentName));

  const bucketCounts: Record<string, number> = {};
  for (const r of classified) {
    if (r.bucketA) bucketCounts[r.bucketA] = (bucketCounts[r.bucketA] || 0) + 1;
  }

  return NextResponse.json({
    ok: true,
    summary: {
      totalGstLedgers: classified.length,
      highConfidence: classified.filter((r) => r.confidence === "HIGH").length,
      ambiguousDirection: classified.filter((r) => r.ambiguousDirection).length,
      alreadyStandard: classified.filter((r) => r.alreadyStandard).length,
      needsRename: classified.filter((r) => !r.alreadyStandard).length,
      buckets: bucketCounts,
    },
    autoSelectTest,
    rows: classified,
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = applySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || (!access.permissions.canPost && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json({ error: "RBAC: posting or admin permission required." }, { status: 403 });
  }
  const branchEntityId = access.permissions.entityId;
  if (branchEntityId && d.entityId && d.entityId !== branchEntityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  const effectiveEntityId = branchEntityId || d.entityId || null;

  await ensureErpSchemaReady();

  const conds = [eq(chartOfAccounts.tenant_id, d.tenantId)];
  if (effectiveEntityId) conds.push(eq(chartOfAccounts.entity_id, effectiveEntityId));

  const accRows = await db
    .select({
      id: chartOfAccounts.id,
      entity_id: chartOfAccounts.entity_id,
      name: chartOfAccounts.name,
      tally_original_name: chartOfAccounts.tally_original_name,
      account_group: chartOfAccounts.account_group,
      sub_group: chartOfAccounts.sub_group,
      parent_group_name: chartOfAccounts.parent_group_name,
      gst_duty_head: chartOfAccounts.gst_duty_head,
      gst_rate: chartOfAccounts.gst_rate,
    })
    .from(chartOfAccounts)
    .where(and(...conds));

  // Track used names per entity so duplicate messy ledgers stay distinguishable cleanly
  const usedNamesByEnt = new Map<string, Set<string>>();
  const markName = (eid: string, nm: string) => {
    const s = usedNamesByEnt.get(eid) ?? new Set<string>();
    s.add(nm.toLowerCase());
    usedNamesByEnt.set(eid, s);
  };
  for (const a of accRows) markName(a.entity_id || "GLOBAL", a.name);

  let updatedMeta = 0;
  let renamed = 0;
  let skippedAmbiguous = 0;

  await db.transaction(async (tx) => {
    for (const a of accRows) {
      const cls = classifyGstLedgerABC(a);
      if (!cls.isGstTaxLedger) continue;

      const overrideBucket = d.overrideBuckets?.[a.id] as GstBucketA | undefined;
      const effBucket = overrideBucket || cls.bucketA;
      const shouldRename =
        d.renameNames &&
        (cls.confidence === "HIGH" || d.includeAmbiguous || Boolean(overrideBucket));

      if (!shouldRename && cls.ambiguousDirection) {
        skippedAmbiguous += 1;
      }

      const eidKey = a.entity_id || "GLOBAL";
      let targetName = a.name;
      if (shouldRename && effBucket) {
        const parts = [effBucket, cls.headB, cls.rateC || cls.tagSuffix].filter(Boolean);
        if (cls.rateC && cls.tagSuffix) parts.push(cls.tagSuffix);
        const base =
          cls.reason.startsWith("System GST Electronic")
            ? a.name
            : parts.join(" ") || cls.canonicalName;
        targetName = base;
        if (base.toLowerCase() !== a.name.toLowerCase()) {
          const used = usedNamesByEnt.get(eidKey) ?? new Set<string>();
          let n = 2;
          while (used.has(targetName.toLowerCase())) {
            targetName = `${base} [${n}]`;
            n += 1;
          }
          markName(eidKey, targetName);
        }
      }

      const nextDutyHead = cls.headB || a.gst_duty_head || "";
      const nextRate = cls.rateNum !== null ? cls.rateNum.toFixed(2) : a.gst_rate || "0.00";
      const preservedOrig = a.tally_original_name && a.tally_original_name.trim() ? a.tally_original_name : a.name;

      await tx
        .update(chartOfAccounts)
        .set({
          name: targetName,
          tally_original_name: preservedOrig,
          gst_applicable: true,
          gst_duty_head: nextDutyHead,
          gst_rate: nextRate,
        })
        .where(and(eq(chartOfAccounts.tenant_id, d.tenantId), eq(chartOfAccounts.id, a.id)));

      updatedMeta += 1;
      if (targetName !== a.name) renamed += 1;
    }
  });

  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    actorUserId: user.id,
    actorEmail: user.email || undefined,
    action: "GST_LEDGER_ABC_STANDARDIZE",
    resourceType: "chart_of_accounts",
    resourceId: effectiveEntityId || d.tenantId,
    summary: `Standardized ${updatedMeta} GST ledgers (renamed ${renamed}, skipped ambiguous ${skippedAmbiguous}; tally_original_name preserved verbatim).`,
  });

  return NextResponse.json({
    ok: true,
    updatedMeta,
    renamed,
    skippedAmbiguous,
  });
}

void inArray;
void sql;
