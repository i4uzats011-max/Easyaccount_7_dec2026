import "server-only";
import { neon } from "@neon/ai-sdk-provider";
import { generateText } from "ai";

export interface GatewayModel {
  id: string;
  name?: string;
  owned_by?: string;
  enabled?: boolean;
  unavailable_reason?: string;
  recovery_url?: string;
}

export async function listAiGatewayModels(): Promise<{
  ok: boolean;
  models: GatewayModel[];
  enabledCount: number;
  billingWarning?: string;
  recoveryUrl?: string;
}> {
  const baseUrl = process.env.NEON_AI_GATEWAY_BASE_URL;
  const token = process.env.NEON_AI_GATEWAY_TOKEN;
  if (!baseUrl || !token) {
    return { ok: false, models: [], enabledCount: 0, billingWarning: "AI Gateway env vars missing" };
  }

  const res = await fetch(`${baseUrl}/v1/models`, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
  });
  const json = (await res.json().catch(() => ({}))) as { data?: GatewayModel[] };
  const models = Array.isArray(json.data) ? json.data : [];
  const enabledCount = models.filter((m) => m.enabled).length;
  const firstDisabled = models.find((m) => m.unavailable_reason);

  return {
    ok: res.ok,
    models,
    enabledCount,
    billingWarning:
      enabledCount === 0
        ? firstDisabled?.unavailable_reason ?? "AI Gateway credits required"
        : undefined,
    recoveryUrl: firstDisabled?.recovery_url,
  };
}

export async function askAccountingCopilot(prompt: string, modelId = "gpt-5-mini") {
  const { text } = await generateText({
    model: neon(modelId),
    system:
      "You are an SAP FI/CO & Indian GST/TDS Enterprise Accounting Assistant. Suggest double-entry GL postings (Debit/Credit), HSN/SAC codes, TDS sections (194C/194J/194H), and GST compliance checks concisely.",
    prompt,
  });
  return text;
}
