import { NextResponse, connection } from "next/server";
import { z } from "zod";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import {
  loadBusinessChatbotState,
  recordChatbotFeedback,
  trainBusinessChatbotModel,
} from "@/lib/chatbot-trainer";

const postSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("train"),
    tenantId: z.string().uuid(),
    entityId: z.string().nullable().optional(),
    force: z.boolean().optional().default(true),
  }),
  z.object({
    action: z.literal("feedback"),
    tenantId: z.string().uuid(),
    entityId: z.string().nullable().optional(),
    question: z.string().trim().min(2).max(400),
    preferredAnswer: z.string().trim().min(2).max(1500),
    feedbackType: z.enum(["HELPFUL", "CORRECTION"]),
  }),
]);

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const entityId = url.searchParams.get("entityId") || "";
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!tenantId || !UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const branchEntityId = access.permissions.entityId;
  if (branchEntityId && entityId && entityId !== "ALL" && entityId !== branchEntityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  const effectiveEntityId = branchEntityId || (entityId && entityId !== "ALL" ? entityId : null);

  const state = await loadBusinessChatbotState(tenantId, effectiveEntityId);
  return NextResponse.json({
    ok: true,
    trained: Boolean(state),
    model: state
      ? {
          version: state.version,
          trainedAt: state.trainedAt,
          accuracyScore: state.accuracyScore,
          samplesIndexed: state.samplesIndexed,
          dataFingerprint: state.dataFingerprint,
          qaCorrectionsCount: state.qaCorrections.length,
          vocabularyCount: state.vocabularyAliases.length,
          kpis: state.kpis,
        }
      : null,
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const raw = await request.json().catch(() => null);
  const parsed = postSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  const branchEntityId = access.permissions.entityId;
  if (d.entityId && d.entityId !== "ALL" && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(d.entityId)) {
    return NextResponse.json({ ok: false, error: "Valid entityId UUID required" }, { status: 400 });
  }
  if (branchEntityId && d.entityId && d.entityId !== "ALL" && d.entityId !== branchEntityId) {
    return NextResponse.json({ ok: false, error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  const effectiveEntityId = branchEntityId || (d.entityId && d.entityId !== "ALL" ? d.entityId : null);

  if (d.action === "train") {
    if (!access.permissions.canCreate && access.role !== "MASTER_ADMIN" && access.role !== "AUDITOR") {
      return NextResponse.json({ ok: false, error: "Insufficient permissions to train business chatbot." }, { status: 403 });
    }
    const result = await trainBusinessChatbotModel({
      tenantId: d.tenantId,
      entityId: effectiveEntityId,
      force: d.force,
    });
    return NextResponse.json({
      ok: true,
      skippedNoChange: result.skippedNoChange,
      model: {
        version: result.state.version,
        trainedAt: result.state.trainedAt,
        accuracyScore: result.state.accuracyScore,
        samplesIndexed: result.state.samplesIndexed,
        dataFingerprint: result.state.dataFingerprint,
        qaCorrectionsCount: result.state.qaCorrections.length,
        vocabularyCount: result.state.vocabularyAliases.length,
        kpis: result.state.kpis,
      },
      message: result.skippedNoChange
        ? `Chatbot knowledge index is already up to date (v${result.state.version}, ${result.state.samplesIndexed.toLocaleString("en-IN")} records).`
        : `Chatbot trained on ${result.state.samplesIndexed.toLocaleString("en-IN")} live business records (v${result.state.version}, ${(Number(result.state.accuracyScore) * 100).toFixed(1)}% coverage).`,
    });
  }

  if (!access.permissions.canCreate && access.role !== "MASTER_ADMIN" && access.role !== "AUDITOR") {
    return NextResponse.json({ ok: false, error: "Insufficient permissions to teach chatbot." }, { status: 403 });
  }
  const state = await recordChatbotFeedback({
    tenantId: d.tenantId,
    entityId: effectiveEntityId,
    question: d.question,
    preferredAnswer: d.preferredAnswer,
    feedbackType: d.feedbackType,
    createdBy: user.email || user.id,
  });
  return NextResponse.json({
    ok: true,
    model: {
      version: state.version,
      trainedAt: state.trainedAt,
      accuracyScore: state.accuracyScore,
      samplesIndexed: state.samplesIndexed,
      qaCorrectionsCount: state.qaCorrections.length,
    },
    message:
      d.feedbackType === "CORRECTION"
        ? "Saved your verified business answer to chatbot memory — future similar questions will use it."
        : "Feedback recorded — reinforced this answer in chatbot memory.",
  });
}
