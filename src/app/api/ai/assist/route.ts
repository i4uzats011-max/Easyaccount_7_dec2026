import { NextResponse, connection } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import { askAccountingCopilot, listAiGatewayModels } from "@/lib/ai";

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
  };
  if (!body.prompt?.trim()) {
    return NextResponse.json({ error: "prompt is required" }, { status: 400 });
  }

  try {
    const answer = await askAccountingCopilot(body.prompt.trim(), body.modelId || "gpt-5-mini");
    return NextResponse.json({ ok: true, answer });
  } catch (err) {
    const message = err instanceof Error ? err.message : "AI Gateway error";
    const catalog = await listAiGatewayModels().catch(() => null);
    return NextResponse.json(
      {
        ok: false,
        error: message,
        billingWarning: catalog?.billingWarning ?? null,
        recoveryUrl: catalog?.recoveryUrl ?? null,
      },
      { status: 402 }
    );
  }
}
