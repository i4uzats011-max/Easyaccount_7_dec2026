import { NextResponse, connection } from "next/server";
import { z } from "zod";
import { ensureTenantAccess } from "@/lib/accounting";
import { listAiGatewayModels } from "@/lib/ai";
import { requireSessionUser } from "@/lib/auth/server";
import {
  getChatbotBootstrapMetadata,
  runSmartErpChatbotQuery,
} from "@/lib/smart-erp-chatbot";

const chatRequestSchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().nullable().optional(),
  prompt: z.string().trim().min(1).max(2000),
  modelId: z.string().max(120).optional(),
  useLlmSynthesis: z.boolean().optional().default(true),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(1500),
      })
    )
    .max(10)
    .optional(),
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const entityId = url.searchParams.get("entityId");
  if (!tenantId || !UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID query parameter is required" }, { status: 400 });
  }
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid entityId UUID query parameter is required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const branchEntityId = access.permissions.entityId;
  if (branchEntityId && entityId && entityId !== "ALL" && entityId !== branchEntityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  const effectiveEntityId = branchEntityId || (entityId && entityId !== "ALL" ? entityId : null);

  const [meta, aiCatalog] = await Promise.all([
    getChatbotBootstrapMetadata(tenantId, effectiveEntityId),
    listAiGatewayModels().catch(() => null),
  ]);

  return NextResponse.json({
    ok: true,
    ...meta,
    aiCatalog,
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const rawBody = await request.json().catch(() => ({}));
  const parsed = chatRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "Invalid chatbot payload", issues: parsed.error.issues },
      { status: 400 }
    );
  }

  const access = await ensureTenantAccess(parsed.data.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });
  const branchEntityId = access.permissions.entityId;
  if (parsed.data.entityId && parsed.data.entityId !== "ALL" && !UUID_RE.test(parsed.data.entityId)) {
    return NextResponse.json({ ok: false, error: "Valid entityId UUID required" }, { status: 400 });
  }
  if (branchEntityId && parsed.data.entityId && parsed.data.entityId !== "ALL" && parsed.data.entityId !== branchEntityId) {
    return NextResponse.json({ ok: false, error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  const effectiveEntityId = branchEntityId || (parsed.data.entityId && parsed.data.entityId !== "ALL" ? parsed.data.entityId : null);

  try {
    const reply = await runSmartErpChatbotQuery({
      tenantId: parsed.data.tenantId,
      entityId: effectiveEntityId,
      prompt: parsed.data.prompt,
      modelId: parsed.data.modelId,
      useLlmSynthesis: parsed.data.useLlmSynthesis,
      history: parsed.data.history,
    });
    return NextResponse.json(reply);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Chatbot query failed";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
