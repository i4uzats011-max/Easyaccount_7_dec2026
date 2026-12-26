import "server-only";
import { neon } from "@neon/ai-sdk-provider";
import { streamText } from "ai";

export type RamaModelFamily = "auto" | "gemma4" | "llama3" | "other";
export type RamaWorkMode = "general" | "ca_tax" | "email" | "excel" | "code";

export interface RamaModelOption {
  id: string;
  label: string;
  shortLabel: string;
  family: RamaModelFamily;
  subtitle: string;
  resolvedTag?: string;
  available: boolean;
  parameterSize?: string;
  provider: "ollama" | "neon_gateway" | "auto";
}

export interface RamaCatalogResponse {
  ok: true;
  ollamaOnline: boolean;
  ollamaBaseUrlLabel: string;
  gemma4Installed: string[];
  llama3Installed: string[];
  cloudFallbackAvailable: boolean;
  defaultModelId: string;
  models: RamaModelOption[];
  modes: Array<{ id: RamaWorkMode; label: string; description: string }>;
  checkedAt: string;
}

export interface RamaChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface RamaStreamMetaEvent {
  type: "meta";
  modelUsed: string;
  displayLabel: string;
  family: RamaModelFamily;
  provider: "ollama" | "neon_gateway";
  failoverNote?: string;
}

export interface RamaStreamDeltaEvent {
  type: "delta";
  text: string;
}

export interface RamaStreamDoneEvent {
  type: "done";
  modelUsed: string;
  displayLabel: string;
  family: RamaModelFamily;
  provider: "ollama" | "neon_gateway";
  latencyMs: number;
  charCount: number;
  failoverNote?: string;
}

export interface RamaStreamErrorEvent {
  type: "error";
  error: string;
  triedModels: string[];
}

export type RamaStreamEvent =
  | RamaStreamMetaEvent
  | RamaStreamDeltaEvent
  | RamaStreamDoneEvent
  | RamaStreamErrorEvent;

export const RAMA_WORK_MODES: Array<{
  id: RamaWorkMode;
  label: string;
  description: string;
  instruction: string;
}> = [
  {
    id: "general",
    label: "General",
    description: "Everyday office help in Hindi, Hinglish & English",
    instruction:
      "Handle everyday office, operations, research, translation, summaries, and ERP questions clearly and concisely.",
  },
  {
    id: "ca_tax",
    label: "CA / GST / Tax",
    description: "GST, TDS, Customs BOE, Income Tax & Tally/SAP entries",
    instruction:
      "Act as a senior Indian Chartered Accountant (CA). Cite accurate CGST/IGST Act rules (Sec 16(2) Rule 37 180-day payment, Rule 36(4) GSTR-2B, Rule 138 E-Way Bill Rs 50k), Customs Act (BOE/BCD/SWS landed cost, IMPG IGST), Income Tax Act (Sec 40A(3), 269ST, 43B(h) MSME, TDS 194C/194J/194I/194H/194Q/194A/194T), Ind AS/AS, and show clean Debit/Credit journal entries when helpful. Remind users to verify critical filings with a qualified CA.",
  },
  {
    id: "email",
    label: "Email & Drafts",
    description: "Polite client emails, vendor follow-ups & notices",
    instruction:
      "Draft crisp, professional, ready-to-send emails, WhatsApp messages, payment reminders, vendor follow-ups, and official letters with Subject line, Greeting, Body, and Sign-off. Match the user's preferred language (English, Hindi, or polite Hinglish).",
  },
  {
    id: "excel",
    label: "Excel & Formulas",
    description: "Excel formulas, GSTIN/PAN parsing, Google Sheets & SQL",
    instruction:
      "Give exact, copy-paste-ready Excel / Google Sheets formulas (compatible with classic Excel and Excel 365), explain each part briefly, include a quick example input/output table, and flag edge cases.",
  },
  {
    id: "code",
    label: "Code & Tech",
    description: "Debugging, scripts, JSON/XML, APIs & automation",
    instruction:
      "Write clean, well-structured code inside fenced markdown code blocks with the language tag. Keep explanations direct, practical, and easy for team members to follow.",
  },
];

const BASE_SYSTEM_PROMPT = `You are Rama AI, the internal ChatGPT-style AI assistant for EasyAccount India employees (hosted at erp.easyaccountindia.tech/rama1).
Guidelines:
- Match the user's language naturally: if they write in Hinglish, reply in clear friendly Hinglish; if in Devanagari Hindi, reply in clear Hindi; if in English, reply in crisp English.
- Format answers cleanly using Markdown: short paragraphs, bullet points, numbered steps, tables when comparing items, and fenced code blocks for formulas/code/JSON/XML.
- Be accurate, honest, and practical. If you are uncertain about a live tax rate, notification, or date-sensitive rule, say so clearly instead of guessing.
- Never claim access to private company database records, client ledgers, or live files unless the user pasted them directly into this chat.`;

const EMBEDDING_ONLY_PATTERN = /embed|bge-|e5-|nomic-embed/i;

const globalState = globalThis as unknown as {
  __rama1Cooldowns?: Map<string, number>;
  __rama1RateWindows?: Map<string, number[]>;
  __rama1ActiveStreams?: Map<string, number>;
};

function getCooldowns(): Map<string, number> {
  if (!globalState.__rama1Cooldowns) globalState.__rama1Cooldowns = new Map();
  return globalState.__rama1Cooldowns;
}

function getRateWindows(): Map<string, number[]> {
  if (!globalState.__rama1RateWindows) globalState.__rama1RateWindows = new Map();
  return globalState.__rama1RateWindows;
}

function getActiveStreams(): Map<string, number> {
  if (!globalState.__rama1ActiveStreams) globalState.__rama1ActiveStreams = new Map();
  return globalState.__rama1ActiveStreams;
}

export function getOllamaBaseUrl(): string {
  const raw = (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").trim();
  return raw.replace(/\/v1\/?$/i, "").replace(/\/+$/, "");
}

export function classifyModelFamily(tag: string): RamaModelFamily {
  const lower = tag.toLowerCase();
  if (lower.includes("gemma4") || lower.includes("gemma-4") || lower.startsWith("myaccount-ca") || lower.startsWith("myaccount-reg") || lower.startsWith("myaccount-erp-verifier")) {
    return "gemma4";
  }
  if (lower.includes("llama3") || lower.includes("llama-3")) {
    return "llama3";
  }
  return "other";
}

export function formatModelDisplayLabel(tag: string): string {
  const lower = tag.toLowerCase();
  if (lower.startsWith("myaccount-ca")) return `Gemma 4 CA Pro (${tag})`;
  if (lower.includes("gemma4:31b")) return `Gemma 4 31B (${tag})`;
  if (lower.includes("gemma4:e4b")) return `Gemma 4 (${tag})`;
  if (lower.includes("gemma4") || lower.includes("gemma-4")) return `Gemma 4 (${tag})`;
  if (lower.includes("llama3.3")) return `Llama 3.3 (${tag})`;
  if (lower.includes("llama3.2")) return `Llama 3.2 (${tag})`;
  if (lower.includes("llama3.1")) return `Llama 3.1 (${tag})`;
  if (lower.includes("llama3") || lower.includes("llama-3")) return `Llama 3 (${tag})`;
  return tag;
}

export function checkRamaRateLimit(ip: string): {
  allowed: boolean;
  reason?: string;
  retryAfterSec?: number;
} {
  const key = ip || "unknown";
  const now = Date.now();
  const windowMs = 60_000;
  const maxPerMinute = 20;
  const maxConcurrent = 2;

  const active = getActiveStreams().get(key) ?? 0;
  if (active >= maxConcurrent) {
    return {
      allowed: false,
      reason: "Please wait for your current response to finish before starting another chat.",
      retryAfterSec: 5,
    };
  }

  const windows = getRateWindows();
  const recent = (windows.get(key) ?? []).filter((ts) => now - ts < windowMs);
  if (recent.length >= maxPerMinute) {
    const oldest = recent[0] ?? now;
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
    windows.set(key, recent);
    return {
      allowed: false,
      reason: `Too many requests. Please wait ${retryAfterSec}s and try again.`,
      retryAfterSec,
    };
  }
  recent.push(now);
  windows.set(key, recent);

  // Light housekeeping so the Map stays bounded in long-lived PM2 processes
  if (windows.size > 2000) {
    for (const [k, list] of windows.entries()) {
      const alive = list.filter((ts) => now - ts < windowMs);
      if (alive.length === 0) windows.delete(k);
      else windows.set(k, alive);
    }
  }
  return { allowed: true };
}

export function acquireRamaStreamSlot(ip: string): () => void {
  const key = ip || "unknown";
  const map = getActiveStreams();
  map.set(key, (map.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (map.get(key) ?? 1) - 1;
    if (next <= 0) map.delete(key);
    else map.set(key, next);
  };
}

interface InstalledTag {
  id: string;
  parameterSize?: string;
}

async function fetchOllamaTags(timeoutMs = 2500): Promise<{
  ok: boolean;
  tags: InstalledTag[];
}> {
  const baseUrl = getOllamaBaseUrl();
  try {
    const res = await fetch(`${baseUrl}/api/tags`, {
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, tags: [] };
    const json = (await res.json()) as {
      models?: Array<{
        name?: string;
        model?: string;
        details?: { parameter_size?: string };
      }>;
    };
    const tags: InstalledTag[] = [];
    for (const m of json.models ?? []) {
      const id = String(m.name || m.model || "").trim();
      if (!id || EMBEDDING_ONLY_PATTERN.test(id)) continue;
      tags.push({ id, parameterSize: m.details?.parameter_size });
    }
    return { ok: true, tags };
  } catch {
    return { ok: false, tags: [] };
  }
}

function findFirstMatch(tags: InstalledTag[], tests: RegExp[]): InstalledTag | undefined {
  for (const re of tests) {
    const hit = tags.find((t) => re.test(t.id));
    if (hit) return hit;
  }
  return undefined;
}

export async function getRama1ModelCatalog(): Promise<RamaCatalogResponse> {
  const { ok: ollamaOnline, tags } = await fetchOllamaTags(2500);
  const cloudFallbackAvailable = Boolean(
    process.env.NEON_AI_GATEWAY_BASE_URL && process.env.NEON_AI_GATEWAY_TOKEN
  );

  const gemma4Tags = tags.filter((t) => classifyModelFamily(t.id) === "gemma4");
  const llama3Tags = tags.filter((t) => classifyModelFamily(t.id) === "llama3");

  const gemma4Fast = findFirstMatch(gemma4Tags, [
    /^gemma4:e4b$/i,
    /^gemma4:latest$/i,
    /^gemma4:(?!31b)/i,
    /^myaccount-ca/i,
  ]);
  const gemma4Ca = findFirstMatch(gemma4Tags, [/^myaccount-ca/i, /^gemma4:e4b$/i]);
  const gemma4Deep = findFirstMatch(gemma4Tags, [/^gemma4:31b/i, /31b|27b|32b/i]);
  const llama3Best = findFirstMatch(llama3Tags, [
    /^llama3\.1:8b$/i,
    /^llama3\.3/i,
    /^llama3\.2/i,
    /^llama3\.1/i,
    /^llama3/i,
  ]);

  const models: RamaModelOption[] = [
    {
      id: "auto",
      label: "Auto (Gemma 4 → Llama 3)",
      shortLabel: "Auto",
      family: "auto",
      subtitle: "Starts with Gemma 4 and fails over cleanly to Llama 3",
      resolvedTag: gemma4Fast?.id || llama3Best?.id,
      available: Boolean(gemma4Fast || llama3Best || tags.length > 0 || cloudFallbackAvailable),
      provider: "auto",
    },
    {
      id: "gemma4",
      label: "Gemma 4",
      shortLabel: "Gemma 4",
      family: "gemma4",
      subtitle: gemma4Fast
        ? `Fast & sharp Hindi / Hinglish / English (${gemma4Fast.id})`
        : "Fast & sharp everyday assistant (expects gemma4:e4b)",
      resolvedTag: gemma4Fast?.id ?? "gemma4:e4b",
      available: Boolean(gemma4Fast),
      parameterSize: gemma4Fast?.parameterSize,
      provider: "ollama",
    },
    {
      id: "gemma4-ca",
      label: "Gemma 4 CA / ERP Pro",
      shortLabel: "Gemma 4 CA",
      family: "gemma4",
      subtitle: gemma4Ca
        ? `Indian GST, TDS, Customs BOE & Tax specialist (${gemma4Ca.id})`
        : "Indian GST, TDS & Tax specialist (myaccount-ca-gemma)",
      resolvedTag: gemma4Ca?.id ?? "myaccount-ca-gemma",
      available: Boolean(gemma4Ca),
      parameterSize: gemma4Ca?.parameterSize,
      provider: "ollama",
    },
    {
      id: "llama3",
      label: "Llama 3",
      shortLabel: "Llama 3",
      family: "llama3",
      subtitle: llama3Best
        ? `Strong drafting, coding & analysis (${llama3Best.id})`
        : "Strong drafting, coding & analysis (expects llama3.1:8b)",
      resolvedTag: llama3Best?.id ?? "llama3.1:8b",
      available: Boolean(llama3Best),
      parameterSize: llama3Best?.parameterSize,
      provider: "ollama",
    },
  ];

  if (gemma4Deep) {
    models.push({
      id: "gemma4-31b",
      label: "Gemma 4 31B (Deep)",
      shortLabel: "Gemma 4 31B",
      family: "gemma4",
      subtitle: `Heavy reasoning & complex drafts — slower on CPU (${gemma4Deep.id})`,
      resolvedTag: gemma4Deep.id,
      available: true,
      parameterSize: gemma4Deep.parameterSize,
      provider: "ollama",
    });
  }

  // Expose any additional installed Gemma 4 / Llama 3 tags not already pinned above
  const alreadyPinned = new Set(
    [gemma4Fast?.id, gemma4Ca?.id, gemma4Deep?.id, llama3Best?.id].filter(Boolean)
  );
  for (const extra of [...gemma4Tags, ...llama3Tags]) {
    if (alreadyPinned.has(extra.id)) continue;
    alreadyPinned.add(extra.id);
    const fam = classifyModelFamily(extra.id);
    models.push({
      id: extra.id,
      label: formatModelDisplayLabel(extra.id),
      shortLabel: fam === "gemma4" ? "Gemma 4" : "Llama 3",
      family: fam,
      subtitle: `Installed Ollama model${extra.parameterSize ? ` (${extra.parameterSize})` : ""}`,
      resolvedTag: extra.id,
      available: true,
      parameterSize: extra.parameterSize,
      provider: "ollama",
    });
  }

  return {
    ok: true,
    ollamaOnline,
    ollamaBaseUrlLabel: "EasyAccount VPS Ollama",
    gemma4Installed: gemma4Tags.map((t) => t.id),
    llama3Installed: llama3Tags.map((t) => t.id),
    cloudFallbackAvailable,
    defaultModelId: "auto",
    models,
    modes: RAMA_WORK_MODES.map((m) => ({
      id: m.id,
      label: m.label,
      description: m.description,
    })),
    checkedAt: new Date().toISOString(),
  };
}

export function buildRamaSystemPrompt(mode: RamaWorkMode): string {
  const found = RAMA_WORK_MODES.find((m) => m.id === mode) ?? RAMA_WORK_MODES[0];
  return `${BASE_SYSTEM_PROMPT}\n\nActive Mode — ${found.label}: ${found.instruction}`;
}

export function resolveRamaCandidateChain(
  requestedModelId: string | undefined,
  installedIds: string[]
): string[] {
  const req = (requestedModelId || "auto").trim();
  const hasCatalog = installedIds.length > 0;
  const available = (id: string) => !hasCatalog || installedIds.includes(id);

  const candidates: string[] = [];
  const push = (id?: string) => {
    if (!id) return;
    const clean = id.trim();
    if (!clean || !available(clean)) return;
    if (!candidates.includes(clean)) candidates.push(clean);
  };

  const gemma4Matches = installedIds.filter((id) => classifyModelFamily(id) === "gemma4");
  const llama3Matches = installedIds.filter((id) => classifyModelFamily(id) === "llama3");
  const pickFastGemma4 = () => {
    push(gemma4Matches.find((id) => /^gemma4:e4b$/i.test(id)));
    push(gemma4Matches.find((id) => /^gemma4:latest$/i.test(id)));
    push(gemma4Matches.find((id) => /^gemma4:(?!31b)/i.test(id)));
    push("gemma4:e4b");
    push(gemma4Matches.find((id) => /^myaccount-ca/i.test(id)));
    push("myaccount-ca-gemma");
    for (const g of gemma4Matches) {
      if (!/31b|32b|70b/i.test(g)) push(g);
    }
  };
  const pickLlama3 = () => {
    push(llama3Matches.find((id) => /^llama3\.1:8b$/i.test(id)));
    push("llama3.1:8b");
    for (const l of llama3Matches) {
      if (!/70b|405b/i.test(l)) push(l);
    }
    push("llama3.1");
    push("llama3");
  };

  if (req === "llama3") {
    pickLlama3();
    pickFastGemma4();
  } else if (req === "gemma4-ca") {
    push(gemma4Matches.find((id) => /^myaccount-ca/i.test(id)));
    push("myaccount-ca-gemma");
    pickFastGemma4();
    pickLlama3();
  } else if (req === "gemma4-31b") {
    push(gemma4Matches.find((id) => /^gemma4:31b/i.test(id)));
    push("gemma4:31b");
    pickFastGemma4();
    pickLlama3();
  } else if (req === "gemma4" || req === "auto") {
    pickFastGemma4();
    pickLlama3();
  } else {
    // Explicit exact tag (e.g. llama3.2:3b or gemma4:12b)
    push(req);
    if (classifyModelFamily(req) === "llama3") {
      pickLlama3();
      pickFastGemma4();
    } else {
      pickFastGemma4();
      pickLlama3();
    }
  }

  // Secondary installed non-embedding local fallbacks only at the very end
  push("qwen2.5:3b");
  push("gemma2:2b");
  for (const id of installedIds) {
    if (!/31b|32b|70b|405b|moondream/i.test(id)) push(id);
  }

  return candidates;
}

/**
 * Stateful streaming filter that removes <think>...</think> reasoning blocks
 * across arbitrary chunk boundaries so internal thinking tokens never leak to the UI.
 */
export function createThinkTagFilter() {
  let inThink = false;
  let buffer = "";
  const OPEN = "<think>";
  const CLOSE = "</think>";

  const longestSuffixPrefixLen = (text: string, tag: string) => {
    const maxLen = Math.min(text.length, tag.length - 1);
    for (let len = maxLen; len > 0; len--) {
      if (tag.startsWith(text.slice(-len).toLowerCase())) return len;
    }
    return 0;
  };

  return {
    push(chunk: string): string {
      if (!chunk) return "";
      buffer += chunk;
      let output = "";

      while (buffer.length > 0) {
        const lower = buffer.toLowerCase();
        if (!inThink) {
          const openIdx = lower.indexOf(OPEN);
          if (openIdx >= 0) {
            output += buffer.slice(0, openIdx);
            buffer = buffer.slice(openIdx + OPEN.length);
            inThink = true;
            continue;
          }
          const hold = longestSuffixPrefixLen(buffer, OPEN);
          output += buffer.slice(0, buffer.length - hold);
          buffer = buffer.slice(buffer.length - hold);
          break;
        } else {
          const closeIdx = lower.indexOf(CLOSE);
          if (closeIdx >= 0) {
            buffer = buffer.slice(closeIdx + CLOSE.length).replace(/^\s+/, "");
            inThink = false;
            continue;
          }
          const hold = longestSuffixPrefixLen(buffer, CLOSE);
          buffer = buffer.slice(buffer.length - hold);
          break;
        }
      }
      return output;
    },
    flush(): string {
      const rest = inThink ? "" : buffer;
      buffer = "";
      inThink = false;
      return rest;
    },
  };
}

function combineSignals(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === "function") {
    return AbortSignal.any(signals);
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  for (const s of signals) {
    if (s.aborted) {
      controller.abort();
      break;
    }
    s.addEventListener("abort", onAbort, { once: true });
  }
  return controller.signal;
}

async function openOllamaStream(
  model: string,
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  parentSignal: AbortSignal
): Promise<Response> {
  const baseUrl = getOllamaBaseUrl();
  const isHeavy = /31b|32b|70b/i.test(model);
  const isThinkingModel = /gemma4|qwen3|deepseek-r1|myaccount-ca|myaccount-reg|myaccount-erp-verifier/i.test(model);
  const connectTimeoutMs = isHeavy ? 180_000 : 120_000;

  const makeBody = (disableThink: boolean) =>
    JSON.stringify({
      model,
      messages,
      stream: true,
      keep_alive: "60m",
      ...(disableThink ? { think: false } : {}),
      options: {
        temperature: 0.4,
        num_ctx: 4096,
        num_predict: isHeavy ? 1024 : 900,
      },
    });

  // Timeout applies only until response headers arrive so long CPU streams never cut off mid-sentence
  const doFetch = async (disableThink: boolean) => {
    const connectController = new AbortController();
    const timer = setTimeout(() => connectController.abort(), connectTimeoutMs);
    try {
      return await fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: makeBody(disableThink),
        signal: combineSignals([parentSignal, connectController.signal]),
      });
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await doFetch(isThinkingModel);

  if (!res.ok && res.status === 400 && isThinkingModel) {
    res = await doFetch(false);
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => `HTTP ${res.status}`);
    throw new Error(`Ollama ${model} HTTP ${res.status}: ${errText.slice(0, 140)}`);
  }
  if (!res.body) {
    throw new Error(`Ollama ${model} returned an empty response body`);
  }
  return res;
}

export function createRama1ChatStream(input: {
  messages: RamaChatMessage[];
  modelId?: string;
  mode: RamaWorkMode;
  signal: AbortSignal;
  onCleanup?: () => void;
}): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const startedAt = Date.now();
  const systemPrompt = buildRamaSystemPrompt(input.mode);
  const ollamaMessages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: systemPrompt },
    ...input.messages.map((m) => ({ role: m.role, content: m.content })),
  ];

  const writeEvent = (
    controller: ReadableStreamDefaultController<Uint8Array>,
    event: RamaStreamEvent
  ) => {
    controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
  };

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const triedModels: string[] = [];
      const cooldowns = getCooldowns();
      const now = Date.now();
      let cleanedUp = false;
      const cleanup = () => {
        if (!cleanedUp) {
          cleanedUp = true;
          input.onCleanup?.();
        }
      };

      try {
        const { tags } = await fetchOllamaTags(2000);
        const installedIds = tags.map((t) => t.id);
        const candidates = resolveRamaCandidateChain(input.modelId, installedIds);
        const explicitHeavy = input.modelId === "gemma4-31b" || /31b|32b|70b/i.test(input.modelId || "");

        // 1. Try local VPS Ollama Gemma 4 / Llama 3 chain
        const maxAttempts = Math.min(candidates.length, 4);
        for (let i = 0; i < maxAttempts; i++) {
          if (input.signal.aborted) return;
          const model = candidates[i];
          const coolUntil = cooldowns.get(model) ?? 0;
          if (coolUntil > now && i < candidates.length - 1 && !explicitHeavy) {
            triedModels.push(`${model}(cooldown)`);
            continue;
          }

          const family = classifyModelFamily(model);
          const displayLabel = formatModelDisplayLabel(model);
          let emittedAny = false;
          let charCount = 0;

          try {
            const res = await openOllamaStream(model, ollamaMessages, input.signal);
            const reader = res.body!.getReader();
            const filter = createThinkTagFilter();
            let lineBuf = "";
            let sentMeta = false;
            const failoverNote =
              triedModels.length > 0 ? `Failover after: ${triedModels.join(" → ")}` : undefined;

            const emitText = (text: string) => {
              if (!text) return;
              if (!sentMeta) {
                sentMeta = true;
                writeEvent(controller, {
                  type: "meta",
                  modelUsed: model,
                  displayLabel,
                  family,
                  provider: "ollama",
                  failoverNote,
                });
              }
              emittedAny = true;
              charCount += text.length;
              writeEvent(controller, { type: "delta", text });
            };

            while (true) {
              if (input.signal.aborted) {
                await reader.cancel().catch(() => undefined);
                break;
              }
              const { value, done } = await reader.read();
              if (done) break;
              lineBuf += decoder.decode(value, { stream: true });
              const lines = lineBuf.split("\n");
              lineBuf = lines.pop() ?? "";

              for (const raw of lines) {
                const trimmed = raw.trim();
                if (!trimmed) continue;
                let parsed: {
                  message?: { content?: string };
                  error?: string;
                  done?: boolean;
                };
                try {
                  parsed = JSON.parse(trimmed) as {
                    message?: { content?: string };
                    error?: string;
                    done?: boolean;
                  };
                } catch {
                  continue;
                }
                if (parsed.error) {
                  throw new Error(parsed.error);
                }
                if (parsed.message?.content) {
                  emitText(filter.push(parsed.message.content));
                }
              }
            }

            if (lineBuf.trim()) {
              try {
                const parsed = JSON.parse(lineBuf.trim()) as {
                  message?: { content?: string };
                };
                if (parsed.message?.content) {
                  emitText(filter.push(parsed.message.content));
                }
              } catch {
                // ignore partial trailing line
              }
            }
            emitText(filter.flush());

            if (!emittedAny && !input.signal.aborted) {
              throw new Error(`Model ${model} returned empty output`);
            }

            if (!input.signal.aborted) {
              writeEvent(controller, {
                type: "done",
                modelUsed: model,
                displayLabel,
                family,
                provider: "ollama",
                latencyMs: Date.now() - startedAt,
                charCount,
                failoverNote,
              });
            }
            return;
          } catch (err) {
            if (input.signal.aborted) return;
            const msg = err instanceof Error ? err.message : String(err);
            cooldowns.set(model, Date.now() + 45_000);
            triedModels.push(`${model}: ${msg.slice(0, 80)}`);
            if (emittedAny) {
              writeEvent(controller, {
                type: "error",
                error: `Stream interrupted from ${displayLabel}: ${msg.slice(0, 140)}`,
                triedModels,
              });
              return;
            }
          }
        }

        // 2. Optional Neon AI Gateway fallback if configured on this environment
        if (
          !input.signal.aborted &&
          process.env.NEON_AI_GATEWAY_BASE_URL &&
          process.env.NEON_AI_GATEWAY_TOKEN
        ) {
          const gwModel = "gpt-5-mini";
          try {
            const result = streamText({
              model: neon(gwModel),
              system: systemPrompt,
              messages: input.messages.map((m) => ({ role: m.role, content: m.content })),
              abortSignal: input.signal,
            });
            const failoverNote =
              triedModels.length > 0
                ? `VPS Ollama unavailable; served via cloud fallback (${triedModels.join(" → ")})`
                : undefined;
            let charCount = 0;
            let sentMeta = false;
            for await (const delta of result.textStream) {
              if (input.signal.aborted) break;
              if (!delta) continue;
              if (!sentMeta) {
                sentMeta = true;
                writeEvent(controller, {
                  type: "meta",
                  modelUsed: gwModel,
                  displayLabel: `Cloud Fallback (${gwModel})`,
                  family: "other",
                  provider: "neon_gateway",
                  failoverNote,
                });
              }
              charCount += delta.length;
              writeEvent(controller, { type: "delta", text: delta });
            }
            if (charCount > 0 && !input.signal.aborted) {
              writeEvent(controller, {
                type: "done",
                modelUsed: gwModel,
                displayLabel: `Cloud Fallback (${gwModel})`,
                family: "other",
                provider: "neon_gateway",
                latencyMs: Date.now() - startedAt,
                charCount,
                failoverNote,
              });
              return;
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            triedModels.push(`neon_gateway(${gwModel}): ${msg.slice(0, 80)}`);
          }
        }

        if (!input.signal.aborted) {
          writeEvent(controller, {
            type: "error",
            error:
              "Gemma 4 aur Llama 3 abhi connect nahi ho pa rahe hain (VPS Ollama offline ya busy hai). Thodi der baad Retry karein ya IT/Admin se Ollama service check karwayein.",
            triedModels,
          });
        }
      } finally {
        cleanup();
        try {
          controller.close();
        } catch {
          // already closed/aborted
        }
      }
    },
    cancel() {
      input.onCleanup?.();
    },
  });
}
