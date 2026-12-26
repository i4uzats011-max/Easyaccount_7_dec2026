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
  useLlmSynthesis: z.boolean().optional().default(false),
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

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const entityId = url.searchParams.get("entityId");
  if (!tenantId) {
    return NextResponse.json({ error: "tenantId query parameter is required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const [meta, aiCatalog] = await Promise.all([
    getChatbotBootstrapMetadata(tenantId, entityId && entityId !== "ALL" ? entityId : null),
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

  try {
    const reply = await runSmartErpChatbotQuery({
      tenantId: parsed.data.tenantId,
      entityId: parsed.data.entityId ?? null,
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
