import { NextResponse, connection } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import { askAccountingCopilotDetailed, listAiGatewayModels } from "@/lib/ai";

export async function GET() {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const catalog = await listAiGatewayModels();
  return NextResponse.json(catalog);
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as {
    prompt?: string;
    modelId?: string;
    contextSummary?: string;
  };
  if (!body.prompt?.trim()) {
    return NextResponse.json({ error: "prompt is required" }, { status: 400 });
  }

  try {
    const result = await askAccountingCopilotDetailed(
      body.prompt.trim(),
      body.modelId || undefined,
      body.contextSummary
    );
    return NextResponse.json({
      ok: true,
      answer: result.answer,
      modelUsed: result.modelUsed,
      providerUsed: result.providerUsed,
      latencyMs: result.latencyMs,
      failoverTrace: result.failoverTrace,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "AI service error";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
