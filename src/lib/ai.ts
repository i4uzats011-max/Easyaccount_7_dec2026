import "server-only";
import { neon } from "@neon/ai-sdk-provider";
import { generateText } from "ai";

export interface GatewayModel {
  id: string;
  name?: string;
  owned_by?: string;
  provider?: "ollama" | "neon_gateway" | "offline_rule_engine";
  enabled?: boolean;
  parameterSize?: string;
  capabilities?: string[];
  unavailable_reason?: string;
  recovery_url?: string;
}

export interface AiCallTelemetry {
  totalCalls: number;
  ollamaSuccess: number;
  gatewaySuccess: number;
  ruleEngineFallbackSuccess: number;
  failoversTriggered: number;
  lastProviderUsed: string;
  lastModelUsed: string;
  lastLatencyMs: number;
  recentCalls: Array<{
    ts: string;
    provider: string;
    model: string;
    latencyMs: number;
    status: "ok" | "failover";
    note?: string;
  }>;
}

const CA_ACCOUNTING_SYSTEM_PROMPT = `You are an expert Indian Chartered Accountant (CA), SAP FI/CO & Enterprise Compliance Copilot for EasyAccount Cloud ERP.
Follow ALL Indian statutory & accounting rules when advising, preventing accountant errors, or auditing:
1. Income Tax Act 1961 & Income Tax Act 2025 (w.e.f. 01-Apr-2026): Sec 40A(3)/36(4) (>Rs 10,000 cash expense disallowed; Rs 35,000 goods carriage freight), Sec 269SS/269T (>=Rs 20,000 cash loan acceptance/repayment penalty), Sec 269ST (>=Rs 2,00,000 cash receipt penalty), Sec 43B(h) (45d MSME), Sec 194C (>Rs 30k single / >Rs 1L aggregate)/194J/194I/194H (2%)/194Q/194T/194A TDS, Sec 206C TCS (206C(1H) omitted), Sec 87A New Regime marginal relief & Rule 119A ₹100 rounding, Form 3CD Clauses 20/21(d)/22/31/34/44.
2. CGST Act 2017 & Customs Act 1962: Sec 16(2) Rule 37 (180-day payment tracking + 18% interest u/s 50(3)), Rule 36(4) GSTR-2B/IMS match, Rule 46 (6-digit HSN >Rs 5 Cr turnover, dispatch-from address & bank details), Rule 138 EWB (>=Rs 50,000), B2CL (>Rs 1L inter-state w.e.f. 01-Nov-2024, Notif. 12/2024-CT), BOE/Port Code/BCD+SWS Landed Cost on IMPG imports.
3. Forex (AS 11 / Ind AS 21) & Banking (BRS / Stale Cheques / EMI Principal vs Interest split).
4. Companies Act 2013 & Partnership Tax: Sec 2(87) Holding-Subsidiary-Branch, Ind AS 110 consolidation, Sec 185/186/188, MCA Rule 11(g) Edit Log, SAP OB52 Period Lock, Partnership Sec 40(b) 12% interest & remuneration slabs + Sec 194T TDS.
5. Payroll Acts: EPF (12%+12% @15k, A/c 2 min Rs 500 live / Rs 75 nil return, Sec 36(1)(va)), ESI (0.75%+3.25% <=21k), Gratuity Act (15/26 formula >=5y, Sec 10(10)/40A(7)), Bonus Act (8.33%-20% @7k/MinWage, Sec 43B(c)).
Respond concisely with actionable Debit/Credit GL entries, section citations, Do's/Don'ts, and concrete remediation steps.`;

const EMBEDDING_ONLY_PATTERN = /embed|bge-|e5-|nomic-embed/i;

const globalTelemetry = globalThis as unknown as {
  __myaccountAiTelemetry?: AiCallTelemetry;
  __myaccountAiCooldowns?: Map<string, number>;
};

function getTelemetryStore(): AiCallTelemetry {
  if (!globalTelemetry.__myaccountAiTelemetry) {
    globalTelemetry.__myaccountAiTelemetry = {
      totalCalls: 0,
      ollamaSuccess: 0,
      gatewaySuccess: 0,
      ruleEngineFallbackSuccess: 0,
      failoversTriggered: 0,
      lastProviderUsed: "ollama",
      lastModelUsed: getDefaultOllamaModel(),
      lastLatencyMs: 0,
      recentCalls: [],
    };
  }
  return globalTelemetry.__myaccountAiTelemetry;
}

function getCooldownMap(): Map<string, number> {
  if (!globalTelemetry.__myaccountAiCooldowns) {
    globalTelemetry.__myaccountAiCooldowns = new Map<string, number>();
  }
  return globalTelemetry.__myaccountAiCooldowns;
}

export function getAiRuntimeTelemetry(): AiCallTelemetry {
  return getTelemetryStore();
}

export function getOllamaBaseUrl(): string {
  const raw = (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").trim();
  return raw.replace(/\/v1\/?$/i, "").replace(/\/+$/, "");
}

export function getDefaultOllamaModel(): string {
  return (process.env.OLLAMA_MODEL || "gemma4:e4b").trim();
}

function stripThinkingTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

function recordTelemetry(entry: {
  provider: string;
  model: string;
  latencyMs: number;
  status: "ok" | "failover";
  note?: string;
}) {
  const t = getTelemetryStore();
  t.totalCalls++;
  if (entry.provider === "ollama") t.ollamaSuccess++;
  else if (entry.provider === "neon_gateway") t.gatewaySuccess++;
  else t.ruleEngineFallbackSuccess++;
  if (entry.status === "failover") t.failoversTriggered++;
  t.lastProviderUsed = entry.provider;
  t.lastModelUsed = entry.model;
  t.lastLatencyMs = entry.latencyMs;
  t.recentCalls.unshift({ ts: new Date().toISOString(), ...entry });
  if (t.recentCalls.length > 25) t.recentCalls.length = 25;
}

async function fetchInstalledOllamaModels(timeoutMs = 2500): Promise<{
  ok: boolean;
  baseUrl: string;
  models: GatewayModel[];
}> {
  const baseUrl = getOllamaBaseUrl();
  try {
    const res = await fetch(`${baseUrl}/api/tags`, {
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, baseUrl, models: [] };
    const json = (await res.json()) as {
      models?: Array<{
        name?: string;
        model?: string;
        details?: { parameter_size?: string; family?: string };
        capabilities?: string[];
      }>;
    };
    const rawList = Array.isArray(json.models) ? json.models : [];
    const models: GatewayModel[] = rawList
      .map((m) => {
        const id = String(m.name || m.model || "").trim();
        if (!id || EMBEDDING_ONLY_PATTERN.test(id)) return null;
        return {
          id,
          name: `${id}${m.details?.parameter_size ? ` (${m.details.parameter_size})` : ""} — VPS Ollama`,
          owned_by: "local-vps-ollama",
          provider: "ollama" as const,
          enabled: true,
          parameterSize: m.details?.parameter_size,
          capabilities: Array.isArray(m.capabilities) ? m.capabilities : ["completion"],
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    // Prioritize dedicated custom CA model + fast local models + gemma4 + llama3.1
    const rank = (id: string) => {
      if (id.startsWith("myaccount-ca")) return 0;
      if (id.startsWith("myaccount-reg")) return 1;
      if (id.startsWith("myaccount-erp-verifier")) return 2;
      if (id === "gemma4:e4b") return 3;
      if (id.startsWith("myaccount-erp-executor")) return 4;
      if (id.startsWith("qwen")) return 5;
      if (id.startsWith("llama3")) return 6;
      if (id === "gemma4:31b") return 7;
      if (id.startsWith("gemma4")) return 8;
      if (id.startsWith("gemma")) return 9;
      return 10;
    };
    models.sort((a, b) => rank(a.id) - rank(b.id));
    return { ok: true, baseUrl, models };
  } catch {
    return { ok: false, baseUrl, models: [] };
  }
}

export async function listAiGatewayModels(): Promise<{
  ok: boolean;
  models: GatewayModel[];
  enabledCount: number;
  ollamaOk: boolean;
  ollamaBaseUrl: string;
  defaultModel: string;
  billingWarning?: string;
  recoveryUrl?: string;
  telemetry: AiCallTelemetry;
}> {
  const ollama = await fetchInstalledOllamaModels(2500);
  const allModels: GatewayModel[] = [...ollama.models];
  let gatewayWarning: string | undefined;
  let recoveryUrl: string | undefined;

  const base = process.env.NEON_AI_GATEWAY_BASE_URL;
  const token = process.env.NEON_AI_GATEWAY_TOKEN;
  if (base && token) {
    try {
      const url = `${base.replace(/\/$/, "")}/v1/models`;
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
        signal: AbortSignal.timeout(2500),
      });
      if (res.ok) {
        const json = (await res.json()) as { data?: GatewayModel[] };
        for (const m of json.data ?? []) {
          if (m.enabled !== false && !allModels.some((x) => x.id === m.id)) {
            allModels.push({
              ...m,
              provider: "neon_gateway",
              name: `${m.id} — Cloud Fallback`,
            });
          }
        }
      } else {
        const err = await res.json().catch(() => ({}));
        gatewayWarning = err?.error?.message ?? err?.message ?? `Cloud gateway HTTP ${res.status}`;
        recoveryUrl = err?.error?.recovery_url;
      }
    } catch {
      gatewayWarning = "Cloud gateway unreachable; Local Ollama & Offline CA Engine active.";
    }
  }

  // Always expose deterministic built-in CA Compliance Engine so failover never hits zero models
  allModels.push({
    id: "ca-rule-engine-v1",
    name: "CA Statutory Rule Engine (Built-In Offline Failover)",
    owned_by: "myaccount-deterministic-ca",
    provider: "offline_rule_engine",
    enabled: true,
    capabilities: ["income-tax", "gst", "sec-16-2-180d", "ind-as"],
  });

  const enabledCount = allModels.filter((m) => m.enabled !== false).length;
  const preferredDefault =
    ollama.models.find((m) => m.id.startsWith("myaccount-ca"))?.id ||
    ollama.models.find((m) => m.id === getDefaultOllamaModel())?.id ||
    ollama.models[0]?.id ||
    allModels[0]?.id ||
    "ca-rule-engine-v1";

  return {
    ok: ollama.ok || enabledCount > 0,
    models: allModels,
    enabledCount,
    ollamaOk: ollama.ok,
    ollamaBaseUrl: ollama.baseUrl,
    defaultModel: preferredDefault,
    billingWarning: ollama.ok ? undefined : gatewayWarning,
    recoveryUrl,
    telemetry: getTelemetryStore(),
  };
}

async function callOllamaChat(
  model: string,
  prompt: string,
  contextSummary?: string,
  overrideTimeoutMs?: number,
  numPredict = 450
): Promise<string> {
  const baseUrl = getOllamaBaseUrl();
  const is31b = /31b|32b|70b/i.test(model);
  const isGemma4 = /gemma4|myaccount-ca|myaccount-reg|myaccount-erp-verifier/i.test(model);
  const timeoutMs = overrideTimeoutMs ?? (is31b ? 55000 : isGemma4 ? 36000 : 22000);
  const fullUserPrompt = contextSummary?.trim()
    ? `${prompt.trim()}\n\n--- LIVE ERP AUDIT CONTEXT ---\n${contextSummary.trim()}`
    : prompt.trim();

  const messages = [
    { role: "system", content: CA_ACCOUNTING_SYSTEM_PROMPT },
    { role: "user", content: fullUserPrompt },
  ];

  const isThinkingModel = /gemma4|qwen3|deepseek-r1|myaccount-ca|myaccount-reg|myaccount-erp-verifier/i.test(model);
  const makePayload = (disableThink: boolean) => ({
    model,
    messages,
    stream: false,
    keep_alive: "15m",
    ...(disableThink ? { think: false } : {}),
    options: {
      temperature: 0.2,
      num_predict: numPredict,
      num_ctx: 4096,
    },
  });

  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(makePayload(isThinkingModel)),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    // Some Ollama model builds reject think:false with HTTP 400 -> retry once without think param
    if (res.status === 400 && isThinkingModel) {
      const retry = await fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(makePayload(false)),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!retry.ok) {
        const errTxt = await retry.text().catch(() => `HTTP ${retry.status}`);
        throw new Error(`Ollama ${model} HTTP ${retry.status}: ${errTxt.slice(0, 160)}`);
      }
      const rj = (await retry.json()) as { message?: { content?: string } };
      const text = stripThinkingTags(rj.message?.content || "");
      if (!text) throw new Error(`Ollama ${model} returned empty output`);
      return text;
    }
    const errTxt = await res.text().catch(() => `HTTP ${res.status}`);
    throw new Error(`Ollama ${model} HTTP ${res.status}: ${errTxt.slice(0, 160)}`);
  }

  const json = (await res.json()) as { message?: { content?: string } };
  let text = stripThinkingTags(json.message?.content || "");
  if (!text && isThinkingModel) {
    const retry = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(makePayload(false)),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (retry.ok) {
      const rj = (await retry.json()) as { message?: { content?: string } };
      text = stripThinkingTags(rj.message?.content || "");
    }
  }
  if (!text) throw new Error(`Ollama ${model} returned empty response`);
  return text;
}

function buildDeterministicCaFallbackResponse(prompt: string, contextSummary?: string, trace?: string[]): string {
  const lower = `${prompt} ${contextSummary || ""}`.toLowerCase();
  const lines: string[] = [
    "[Built-In CA Statutory Engine — Deterministic Zero-Failure Failover]",
  ];

  if (lower.includes("180") || lower.includes("sec 16") || lower.includes("rule 37") || lower.includes("payment")) {
    lines.push(
      "• GST Sec 16(2) Second Proviso & Rule 37 (180-Day Rule): If a supplier invoice remains unpaid beyond 180 days from invoice date, proportionate Input Tax Credit (ITC) must be reversed in GSTR-3B Table 4(B)(2) along with 18% p.a. interest u/s 50(3).",
      "• Entry on Reversal: Dr. Interest / ITC Reversal Suspense A/c -> Cr. Electronic Credit Ledger / Output Tax Liability.",
      "• Re-availment Entry: Upon supplier payment release, re-claim reversed ITC without any Section 16(4) time limit in GSTR-3B Table 4(A)(5)."
    );
  }
  if (lower.includes("income tax") || lower.includes("40a") || lower.includes("tds") || lower.includes("43b") || lower.includes("269st")) {
    lines.push(
      "• Income Tax Act Safeguards: (1) Sec 40A(3): Avoid cash payments > Rs 10,000/day per person (Rs 35,000 goods carriage freight); (2) Sec 269SS/269T: No cash loans >= Rs 20,000; (3) Sec 269ST: No cash receipts >= Rs 2,00,000; (4) Sec 43B(h): Pay Micro/Small Udyam vendors within 45 days; (5) TDS (ITA 2025 / Finance Act 2025): 194C (1%/2% >30k single or >1L FY agg.), 194J (2%/10% >50k), 194I (2%/10% >50k/mo), 194H (2% >20k), 194T (10% >20k partner), 194Q (0.1% >50L; 206C(1H) omitted w.e.f. 01-Apr-2025)."
    );
  }
  if (lower.includes("freight") || lower.includes("cha") || lower.includes("gst") || lower.includes("b2b") || lower.includes("entry")) {
    lines.push(
      "• Freight / B2B Accounting Treatment: Debit Freight Inward / Direct Expense (HSN/SAC 9965/9967), Debit Input CGST+SGST (or IGST) / RCM Input if GTA 5% RCM, Credit Vendor/Transporter A/c; check Sec 194C TDS if single payment >= Rs 30,000 or aggregate >= Rs 1,00,000."
    );
  }
  if (contextSummary?.trim()) {
    lines.push(`• Live Context Summary Reviewed:\n${contextSummary.trim().slice(0, 600)}`);
  }
  if (trace && trace.length > 0) {
    lines.push(`• Failover Notes: ${trace.join(" -> ")}`);
  }
  return lines.join("\n");
}

export async function askAccountingCopilotDetailed(
  prompt: string,
  requestedModelId?: string,
  contextSummary?: string
): Promise<{
  answer: string;
  modelUsed: string;
  providerUsed: "ollama" | "neon_gateway" | "offline_rule_engine";
  latencyMs: number;
  failoverTrace: string[];
}> {
  const start = Date.now();
  const cooldowns = getCooldownMap();
  const now = Date.now();
  const trace: string[] = [];

  const envFallbacks = (process.env.OLLAMA_FALLBACK_MODELS || "qwen2.5:3b,gemma2:2b,gemma4:e4b,myaccount-ca-gemma,llama3.1:8b")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const ollamaInfo = await fetchInstalledOllamaModels(2000);
  const installedOllamaIds = ollamaInfo.models.map((m) => m.id);

  const candidateOllamaModels: string[] = [];
  const pushOllamaCandidate = (id?: string, explicit = false) => {
    const clean = (id || "").trim();
    if (!clean || clean === "auto" || clean === "ca-rule-engine-v1" || /^gpt-|^claude-|^o[13]-/i.test(clean)) return;
    if (!explicit && /31b|32b|70b|moondream/i.test(clean)) return;
    if (installedOllamaIds.length > 0 && !installedOllamaIds.includes(clean)) return;
    if (!candidateOllamaModels.includes(clean)) candidateOllamaModels.push(clean);
  };

  if (requestedModelId) pushOllamaCandidate(requestedModelId, true);
  pushOllamaCandidate(getDefaultOllamaModel());
  // Ensure fast 2B/3B local models sit right after primary heavy models so CPU failover never stalls
  pushOllamaCandidate("myaccount-erp-executor:latest");
  pushOllamaCandidate("qwen2.5:3b");
  pushOllamaCandidate("gemma2:2b");
  for (const fb of envFallbacks) pushOllamaCandidate(fb);
  for (const inst of installedOllamaIds) pushOllamaCandidate(inst);

  // Move any secondary fast 3B model immediately behind primary candidate[0] when candidate[0] is Gemma4
  if (
    candidateOllamaModels.length >= 3 &&
    /gemma4|myaccount-ca|myaccount-reg|myaccount-erp-verifier/i.test(candidateOllamaModels[0])
  ) {
    const fastIdx = candidateOllamaModels.findIndex(
      (m, i) => i > 0 && /myaccount-erp-executor|qwen2\.5|gemma2:2b/i.test(m)
    );
    if (fastIdx > 1) {
      const [fastModel] = candidateOllamaModels.splice(fastIdx, 1);
      candidateOllamaModels.splice(1, 0, fastModel);
    }
  }

  // 1. Try local VPS Ollama chain (Primary + Bounded Auto-Failover within 52s CPU budget)
  const MAX_OLLAMA_ATTEMPTS = 3;
  const OLLAMA_TOTAL_BUDGET_MS = 52_000;
  let attempts = 0;
  for (let i = 0; i < candidateOllamaModels.length && attempts < MAX_OLLAMA_ATTEMPTS; i++) {
    const elapsed = Date.now() - start;
    const remainingBudget = OLLAMA_TOTAL_BUDGET_MS - elapsed;
    if (remainingBudget < 6000) {
      trace.push("ollama_budget_exhausted");
      break;
    }
    const model = candidateOllamaModels[i];
    const coolUntil = cooldowns.get(`ollama:${model}`) ?? 0;
    if (coolUntil > now) {
      trace.push(`${model}(cooldown)`);
      continue;
    }
    attempts++;
    const isHeavy = /31b|32b|70b/i.test(model);
    const isGemma4 = /gemma4|myaccount-ca|myaccount-reg|myaccount-erp-verifier/i.test(model);
    const defaultCap = isHeavy ? 45_000 : isGemma4 ? 32_000 : 20_000;
    const perTryTimeout = Math.max(6000, Math.min(defaultCap, remainingBudget));
    const perTryTokens = isGemma4 ? 380 : 420;
    try {
      const answer = await callOllamaChat(model, prompt, contextSummary, perTryTimeout, perTryTokens);
      const latencyMs = Date.now() - start;
      const status = trace.length > 0 ? "failover" : "ok";
      recordTelemetry({
        provider: "ollama",
        model,
        latencyMs,
        status,
        note: status === "failover" ? `Recovered via ${model}` : undefined,
      });
      return {
        answer,
        modelUsed: model,
        providerUsed: "ollama",
        latencyMs,
        failoverTrace: trace,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      cooldowns.set(`ollama:${model}`, Date.now() + 60_000);
      trace.push(`${model} failed (${msg.slice(0, 80)})`);
    }
  }

  // 2. Try Neon AI Gateway if configured
  if (
    requestedModelId !== "ca-rule-engine-v1" &&
    process.env.NEON_AI_GATEWAY_BASE_URL &&
    process.env.NEON_AI_GATEWAY_TOKEN
  ) {
    const gwModel =
      requestedModelId && /^gpt-|^claude-|^gemini-/i.test(requestedModelId)
        ? requestedModelId
        : "gpt-5-mini";
    try {
      const fullPrompt = contextSummary?.trim()
        ? `${prompt.trim()}\n\n--- LIVE ERP AUDIT CONTEXT ---\n${contextSummary.trim()}`
        : prompt.trim();
      const { text } = await generateText({
        model: neon(gwModel),
        system: CA_ACCOUNTING_SYSTEM_PROMPT,
        prompt: fullPrompt,
      });
      if (text?.trim()) {
        const latencyMs = Date.now() - start;
        recordTelemetry({
          provider: "neon_gateway",
          model: gwModel,
          latencyMs,
          status: trace.length > 0 ? "failover" : "ok",
        });
        return {
          answer: text.trim(),
          modelUsed: gwModel,
          providerUsed: "neon_gateway",
          latencyMs,
          failoverTrace: trace,
        };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      trace.push(`neon_gateway(${gwModel}) failed (${msg.slice(0, 80)})`);
    }
  }

  // 3. Guaranteed Zero-Failure Deterministic CA Rule Engine Fallback
  const fallbackAnswer = buildDeterministicCaFallbackResponse(prompt, contextSummary, trace);
  const latencyMs = Date.now() - start;
  recordTelemetry({
    provider: "offline_rule_engine",
    model: "ca-rule-engine-v1",
    latencyMs,
    status: "failover",
    note: trace.join(" -> "),
  });
  return {
    answer: fallbackAnswer,
    modelUsed: "ca-rule-engine-v1",
    providerUsed: "offline_rule_engine",
    latencyMs,
    failoverTrace: trace,
  };
}

export async function askAccountingCopilot(prompt: string, modelId?: string) {
  const res = await askAccountingCopilotDetailed(prompt, modelId);
  return res.answer;
}
