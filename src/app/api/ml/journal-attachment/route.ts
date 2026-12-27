import { NextResponse, connection } from "next/server";
import { z } from "zod";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import {
  predictJournalFromAttachment,
  validateJournalAgainstAttachment,
} from "@/lib/journal-attachment-ml";
import {
  loadJournalAttachmentMlState,
  recordJournalAttachmentPattern,
} from "@/lib/journal-attachment-ml-store";

const predictSchema = z.object({
  action: z.literal("predict"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  fileName: z.string().max(260).optional().default(""),
  extractedText: z.string().max(4000).optional().default(""),
  partyName: z.string().max(160).optional().default(""),
  narration: z.string().max(500).optional().default(""),
  draft: z
    .object({
      lines: z.array(
        z.object({
          side: z.enum(["Dr", "Cr"]),
          ledgerName: z.string(),
          gstRate: z.number().optional(),
          hsnCode: z.string().optional(),
        })
      ),
      gstRate: z.number().optional(),
      hasValueSplit: z.boolean().optional(),
      isRcm: z.boolean().optional(),
    })
    .optional(),
});

const learnSchema = z.object({
  action: z.literal("learn"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  voucherId: z.string().uuid(),
  fileName: z.string().min(1).max(260),
  extractedText: z.string().max(4000).optional().default(""),
  partyName: z.string().max(160).optional().default(""),
  partyGstin: z.string().max(20).optional().default(""),
  nature: z.string().max(64).optional().default("JOURNAL"),
  supplyMode: z.enum(["INTRA", "INTER", "IMPORT"]).optional().default("INTRA"),
  hsnSac: z.string().max(20).optional().default(""),
  gstRate: z.number().min(0).max(40).optional().default(0),
  isRcm: z.boolean().optional().default(false),
  transactionalAmount: z.number().nonnegative().optional().default(0),
  taxableAmount: z.number().nonnegative().optional().default(0),
  narration: z.string().max(500).optional().default(""),
  lines: z
    .array(
      z.object({
        side: z.enum(["Dr", "Cr"]),
        ledgerName: z.string().min(1),
        glCode: z.string().optional().default(""),
        amount: z.number().nonnegative(),
        gstRate: z.number().optional().default(0),
        hsnCode: z.string().optional().default(""),
      })
    )
    .min(1),
});

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const entityId = url.searchParams.get("entityId") || "";
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!tenantId || !uuidRe.test(tenantId) || !entityId || !uuidRe.test(entityId)) {
    return NextResponse.json({ error: "Valid tenantId and entityId UUIDs required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  if (access.permissions.entityId && access.permissions.entityId !== entityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }

  const { state, totalSamples, version } = await loadJournalAttachmentMlState(tenantId, entityId);
  return NextResponse.json({
    ok: true,
    version,
    totalSamples,
    entityPatternCount: Object.keys(state.patterns).length,
    entityLinksCount: state.totalLinks || 0,
    patterns: Object.values(state.patterns)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 30),
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);

  if (body?.action === "predict") {
    const parsed = predictSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    const d = parsed.data;
    const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (access.permissions.entityId && access.permissions.entityId !== d.entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

    const { state, totalSamples } = await loadJournalAttachmentMlState(d.tenantId, d.entityId);
    const predictions = predictJournalFromAttachment(state, {
      fileName: d.fileName,
      extractedText: d.extractedText,
      partyName: d.partyName,
      narration: d.narration,
    });
    const validation = d.draft
      ? validateJournalAgainstAttachment(
          state,
          {
            fileName: d.fileName,
            extractedText: d.extractedText,
            partyName: d.partyName,
            narration: d.narration,
          },
          d.draft
        )
      : null;

    return NextResponse.json({
      ok: true,
      predictions,
      validation,
      totalSamples,
      entityPatternCount: Object.keys(state.patterns).length,
    });
  }

  if (body?.action === "learn") {
    const parsed = learnSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    const d = parsed.data;
    const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (access.permissions.entityId && access.permissions.entityId !== d.entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }
    if (!access.permissions.canCreate && access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "Write permission required to train journal attachment ML." }, { status: 403 });
    }

    const pattern = await recordJournalAttachmentPattern(d);
    return NextResponse.json({ ok: true, pattern }, { status: 201 });
  }

  return NextResponse.json({ error: "Unsupported action" }, { status: 400 });
}
