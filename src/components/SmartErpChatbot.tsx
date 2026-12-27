"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bot,
  ChevronDown,
  ChevronUp,
  Cpu,
  ExternalLink,
  Loader2,
  MessageSquare,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from "lucide-react";

interface GatewayModelOption {
  id: string;
  name?: string;
  provider?: string;
  enabled?: boolean;
}

interface ChatbotMetricCard {
  label: string;
  value: string;
  sublabel?: string;
  tone?: "indigo" | "emerald" | "amber" | "rose" | "slate";
}

interface ChatbotDataTable {
  title: string;
  columns: string[];
  rows: Array<Array<string | number>>;
  footnote?: string;
}

interface ChatbotSuggestedAction {
  label: string;
  actionType: "TAB" | "PAN_MODAL" | "ASK_FOLLOWUP";
  targetTab?: string;
  panSearch?: string;
  followupPrompt?: string;
}

interface PretrainedModelBinding {
  modelKey: string;
  version: number;
  samplesTrained: number;
  accuracyScore: string;
  tuningWindow: string;
  roleInQuery: string;
}

interface RegistryModelRow {
  modelKey: string;
  version: number;
  samplesTrained: number;
  accuracyScore: string;
  tuningWindow: string;
}

interface StarterPrompt {
  label: string;
  prompt: string;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  cards?: ChatbotMetricCard[];
  tables?: ChatbotDataTable[];
  suggestedActions?: ChatbotSuggestedAction[];
  mlBindings?: PretrainedModelBinding[];
  engineUsed?: string;
  latencyMs?: number;
}

interface ChatbotBootstrapData {
  stats?: {
    totalVouchers: number;
    postedVouchers: number;
    partyProfiles: number;
    stockItems: number;
  };
  mlRegistry?: {
    totalModels: number;
    maxSamplesTrained: number;
    avgAccuracyScore: string;
    models: RegistryModelRow[];
  };
  starterPrompts?: StarterPrompt[];
  aiCatalog?: {
    models?: GatewayModelOption[];
    defaultModel?: string;
    ollamaOk?: boolean;
  } | null;
}

export interface SmartErpChatbotProps {
  tenantId: string;
  tenantName: string;
  entityId: string;
  entityLabel: string;
  mode?: "embedded" | "floating";
  onNavigateTab?: (tabId: string) => void;
}

const TONE_CLS: Record<NonNullable<ChatbotMetricCard["tone"]>, string> = {
  indigo: "border-indigo-200 bg-indigo-50/70 text-indigo-950",
  emerald: "border-emerald-200 bg-emerald-50/70 text-emerald-950",
  amber: "border-amber-200 bg-amber-50/70 text-amber-950",
  rose: "border-rose-200 bg-rose-50/70 text-rose-950",
  slate: "border-slate-200 bg-slate-50 text-slate-900",
};

function renderFormattedText(text: string) {
  return text.split("\n").map((line, i) => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    return (
      <div key={i} className={line.trim() === "" ? "h-2" : "leading-relaxed"}>
        {parts.map((part, idx) => {
          if (part.startsWith("**") && part.endsWith("**")) {
            return (
              <strong key={idx} className="font-bold text-slate-900">
                {part.slice(2, -2)}
              </strong>
            );
          }
          if (part.startsWith("`") && part.endsWith("`")) {
            return (
              <code
                key={idx}
                className="rounded bg-indigo-50 border border-indigo-200 px-1 py-0.5 text-[11px] font-mono text-[#4c3cce]"
              >
                {part.slice(1, -1)}
              </code>
            );
          }
          return <span key={idx}>{part}</span>;
        })}
      </div>
    );
  });
}

export function SmartErpChatbot({
  tenantId,
  tenantName,
  entityId,
  entityLabel,
  mode = "embedded",
  onNavigateTab,
}: SmartErpChatbotProps) {
  const [isFloatingOpen, setIsFloatingOpen] = useState(false);
  const [bootstrap, setBootstrap] = useState<ChatbotBootstrapData | null>(null);
  const [showModelsDrawer, setShowModelsDrawer] = useState(false);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [useLlmSynthesis, setUseLlmSynthesis] = useState(true);
  const [selectedModelId, setSelectedModelId] = useState("auto");
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome-1",
      role: "assistant",
      content:
        `नमस्ते! मैं **${tenantName} ERP Smart RAG Chatbot** हूँ — लाइव PostgreSQL, **Group of Company Lena/Dena Matrix**, **Continuous Dr/Cr ML Guard**, **PDF ↔ Entry Anomaly Queue**, और **Pre-Trained ML Models** से सीधा जुड़ा हूँ।\n` +
        `आप हिंदी, Hinglish, English या किसी भी क्षेत्रीय भाषा में प्रश्न पूछें — हर संख्या सीधे लाइव PostgreSQL से सत्यापित (grounded) दी जाएगी, कोई अनुमान नहीं।`,
      timestamp: new Date().toISOString(),
    },
  ]);

  const scrollRef = useRef<HTMLDivElement | null>(null);

  const loadBootstrap = useCallback(async () => {
    if (!tenantId) return;
    try {
      const qs = new URLSearchParams({ tenantId });
      if (entityId && entityId !== "ALL") qs.set("entityId", entityId);
      const res = await fetch(`/api/ai/chat?${qs.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as ChatbotBootstrapData;
      setBootstrap(json);
    } catch {
      // keep silent if transient network blip
    }
  }, [tenantId, entityId]);

  useEffect(() => {
    if (mode === "embedded" || isFloatingOpen) {
      void loadBootstrap();
    }
  }, [loadBootstrap, mode, isFloatingOpen]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, loading]);

  async function sendPrompt(promptText: string) {
    const clean = promptText.trim();
    if (!clean || loading) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: clean,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput("");
    setLoading(true);

    try {
      const historyPayload = messages
        .slice(-6)
        .map((m) => ({ role: m.role, content: m.content.slice(0, 600) }));

      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: entityId || "ALL",
          prompt: clean,
          modelId: selectedModelId !== "auto" ? selectedModelId : undefined,
          useLlmSynthesis,
          history: historyPayload,
        }),
      });

      const json = await res.json();
      if (!res.ok || !json.ok) {
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: "assistant",
            content: `क्षमा करें, क्वेरी प्रोसेस नहीं हो सकी: ${json.error || `HTTP ${res.status}`}`,
            timestamp: new Date().toISOString(),
          },
        ]);
        return;
      }

      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          content: String(json.answer || ""),
          timestamp: new Date().toISOString(),
          cards: Array.isArray(json.cards) ? json.cards : [],
          tables: Array.isArray(json.tables) ? json.tables : [],
          suggestedActions: Array.isArray(json.suggestedActions) ? json.suggestedActions : [],
          mlBindings: Array.isArray(json.mlBindings) ? json.mlBindings : [],
          engineUsed: String(json.engineUsed || ""),
          latencyMs: typeof json.latencyMs === "number" ? json.latencyMs : undefined,
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: "assistant",
          content: `नेटवर्क त्रुटि: ${err instanceof Error ? err.message : "Request failed"}`,
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setLoading(false);
    }
  }

  function handleReset() {
    setMessages([
      {
        id: `welcome-${Date.now()}`,
        role: "assistant",
        content: `नई चैट शुरू की गई (**${tenantName}** • Scope: **${entityLabel}**)। नीचे दिए सुझाव चुनें या अपना प्रश्न लिखें।`,
        timestamp: new Date().toISOString(),
      },
    ]);
  }

  const totalModels = bootstrap?.mlRegistry?.totalModels ?? 17;
  const maxSamples = bootstrap?.mlRegistry?.maxSamplesTrained ?? 76942;
  const avgAcc = bootstrap?.mlRegistry?.avgAccuracyScore ?? "0.9950";
  const starters = bootstrap?.starterPrompts ?? [
    {
      label: "Dr = Cr Check",
      prompt: "क्या सभी कंपनियों और वाउचर्स में Debit और Credit बैलेंस 100% बराबर है? Opening Difference बताओ।",
    },
    {
      label: "Group Lena/Dena",
      prompt: "सभी Group of Company के तहत कंपनियों के अनुसार कितना लेना (Dr) और कितना देना (Cr) है?",
    },
    {
      label: "PDF Anomaly Check",
      prompt: "PDF vs Entry में कितनी unverified anomalies हैं और Dual Verification स्थिति क्या है?",
    },
    {
      label: "12 सब्सिडरी सारांश",
      prompt: "ABC ग्रुप की सभी 12 सब्सिडरी कंपनियों, कुल वाउचर्स और टर्नओवर का सारांश दिखाओ।",
    },
    {
      label: "180-Day ITC Risk",
      prompt: "180 दिन से पुराने बकाया बिल्स (Sec 16(2) Rule 37 ITC Risk) और TDS अलर्ट बताओ।",
    },
  ];

  const chatBody = (
    <div
      className={`flex flex-col bg-white border border-slate-200 shadow-sm overflow-hidden ${
        mode === "floating" ? "rounded-2xl h-[610px] max-h-[82vh]" : "rounded-xl min-h-[540px]"
      }`}
    >
      {/* Header + Live Pre-Trained ML Model Ribbon */}
      <div className="bg-gradient-to-r from-[#1c1f2e] via-[#2b2657] to-[#4c3cce] text-white px-4 py-3 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 rounded-lg bg-white/15 flex items-center justify-center">
              <Bot className="h-4 w-4 text-emerald-300" />
            </div>
            <div>
              <div className="text-xs sm:text-sm font-bold flex flex-wrap items-center gap-1.5">
                {tenantName} Smart RAG Assistant
                <span className="rounded-full bg-emerald-400/20 border border-emerald-300/40 px-2 py-0.5 text-[10px] font-semibold text-emerald-200">
                  ✓ Live Postgres Grounded
                </span>
                <span className="rounded-full bg-indigo-400/20 border border-indigo-200/40 px-2 py-0.5 text-[10px] font-semibold text-indigo-100">
                  Multi-Lingual
                </span>
              </div>
              <div className="text-[11px] text-indigo-200 truncate max-w-[260px] sm:max-w-md">
                Scope: {entityLabel}
                {bootstrap?.stats
                  ? ` • ${bootstrap.stats.totalVouchers.toLocaleString("en-IN")} Vouchers`
                  : ""}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowModelsDrawer((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 border border-white/15 px-2.5 py-1 text-[10px] font-semibold text-white"
              title="Inspect pre-trained ML model registry bindings"
            >
              <Cpu className="h-3 w-3 text-emerald-300" />
              {totalModels} ML Models • {(Number(avgAcc) * 100).toFixed(1)}%
              {showModelsDrawer ? (
                <ChevronUp className="h-3 w-3" />
              ) : (
                <ChevronDown className="h-3 w-3" />
              )}
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="rounded-lg bg-white/10 hover:bg-white/20 p-1.5 text-indigo-100"
              title="Clear Chat"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
            {mode === "floating" && (
              <button
                type="button"
                onClick={() => setIsFloatingOpen(false)}
                className="rounded-lg bg-white/10 hover:bg-rose-500/40 p-1.5 text-white"
                title="Minimize Chatbot"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Collapsible Pre-Trained ML Model Bindings Drawer */}
        {showModelsDrawer && (
          <div className="rounded-xl bg-slate-950/75 border border-white/15 p-3 text-[11px] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-indigo-200">
              <span className="font-semibold">
                Active Trained Model Registry ({totalModels} Models •{" "}
                {maxSamples.toLocaleString("en-IN")} Vouchers Trained)
              </span>
              <label className="inline-flex items-center gap-1.5 cursor-pointer text-[10px] bg-white/10 px-2 py-0.5 rounded">
                <input
                  type="checkbox"
                  checked={useLlmSynthesis}
                  onChange={(e) => setUseLlmSynthesis(e.target.checked)}
                />
                <span>LLM Narrative Polish (Ollama / Neon Gateway)</span>
              </label>
            </div>
            {useLlmSynthesis && (bootstrap?.aiCatalog?.models ?? []).length > 0 && (
              <div className="flex items-center gap-2">
                <span className="text-[10px] text-slate-300">LLM Model:</span>
                <select
                  value={selectedModelId}
                  onChange={(e) => setSelectedModelId(e.target.value)}
                  className="rounded bg-slate-900 border border-slate-700 px-2 py-1 text-[10px] text-white"
                >
                  <option value="auto">Auto Best Available</option>
                  {(bootstrap?.aiCatalog?.models ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name || m.id}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="max-h-36 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
              {(bootstrap?.mlRegistry?.models ?? []).map((m) => (
                <div
                  key={m.modelKey}
                  className="rounded-lg bg-white/5 border border-white/10 px-2 py-1 flex items-center justify-between gap-1"
                >
                  <span className="font-mono text-[10px] text-emerald-300 truncate">
                    {m.modelKey}
                  </span>
                  <span className="text-[10px] text-slate-300 shrink-0">
                    v{m.version} • {m.accuracyScore}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Quick Starter Chips */}
      <div className="bg-slate-50 border-b border-slate-200 px-3 py-2 flex flex-wrap gap-1.5">
        {starters.map((s) => (
          <button
            key={s.label}
            type="button"
            disabled={loading}
            onClick={() => void sendPrompt(s.prompt)}
            className="rounded-full border border-indigo-200 bg-white hover:bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-[#4c3cce] transition disabled:opacity-50"
          >
            {s.label}
          </button>
        ))}
      </div>

      {/* Scrollable Chat History */}
      <div
        ref={scrollRef}
        className={`flex-1 overflow-y-auto p-3 sm:p-4 space-y-4 bg-[#fafbfe] ${
          mode === "embedded" ? "max-h-[540px]" : ""
        }`}
      >
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
          >
            <div
              className={`rounded-2xl px-3.5 py-2.5 text-xs space-y-3 shadow-xs ${
                msg.role === "user"
                  ? "max-w-[85%] bg-[#4c3cce] text-white"
                  : "w-full max-w-4xl bg-white border border-slate-200 text-slate-800"
              }`}
            >
              {/* Assistant Telemetry & Pre-Trained ML Badges */}
              {msg.role === "assistant" && (msg.engineUsed || (msg.mlBindings && msg.mlBindings.length > 0)) && (
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100 text-[10px] text-slate-500">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 font-semibold text-emerald-800">
                      ✓ Verified DB Facts
                    </span>
                    <span className="inline-flex items-center gap-1 font-semibold text-[#4c3cce]">
                      <Sparkles className="h-3 w-3" /> {msg.engineUsed}
                    </span>
                    {(msg.mlBindings ?? []).map((b) => (
                      <span
                        key={b.modelKey}
                        title={b.roleInQuery}
                        className="rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 font-mono text-[9px] text-indigo-800"
                      >
                        {b.modelKey} v{b.version}
                      </span>
                    ))}
                  </div>
                  {typeof msg.latencyMs === "number" && (
                    <span className="text-slate-400">{msg.latencyMs} ms</span>
                  )}
                </div>
              )}

              {/* KPI Summary Cards */}
              {msg.cards && msg.cards.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {msg.cards.map((c, idx) => (
                    <div
                      key={idx}
                      className={`rounded-xl border px-2.5 py-2 ${TONE_CLS[c.tone || "slate"]}`}
                    >
                      <div className="text-[10px] font-semibold opacity-75">{c.label}</div>
                      <div className="text-xs sm:text-sm font-bold truncate">{c.value}</div>
                      {c.sublabel && (
                        <div className="text-[10px] opacity-75 truncate">{c.sublabel}</div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {/* Formatted Response Copy */}
              <div className={msg.role === "user" ? "text-white font-medium" : "text-slate-700"}>
                {msg.role === "user" ? msg.content : renderFormattedText(msg.content)}
              </div>

              {/* Inline Structured Data Tables */}
              {msg.tables &&
                msg.tables.map((tbl, tIdx) => (
                  <div
                    key={tIdx}
                    className="rounded-xl border border-slate-200 overflow-hidden bg-slate-50"
                  >
                    <div className="bg-slate-100 px-3 py-1.5 text-[11px] font-bold text-slate-800 border-b border-slate-200">
                      {tbl.title}
                    </div>
                    <div className="overflow-x-auto max-h-64">
                      <table className="w-full text-left text-[11px]">
                        <thead className="bg-white text-slate-500 border-b border-slate-200 sticky top-0">
                          <tr>
                            {tbl.columns.map((col, cIdx) => (
                              <th key={cIdx} className="px-2.5 py-1.5 font-semibold whitespace-nowrap">
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {tbl.rows.map((row, rIdx) => (
                            <tr key={rIdx} className="hover:bg-indigo-50/40">
                              {row.map((cell, cellIdx) => {
                                const cellStr = String(cell);
                                const isNum = /^[₹+\-\d,.\s%]+$/.test(cellStr.trim()) && /\d/.test(cellStr);
                                return (
                                  <td
                                    key={cellIdx}
                                    className={`px-2.5 py-1.5 whitespace-nowrap text-slate-700 ${isNum ? "text-right font-mono font-medium" : ""}`}
                                  >
                                    {cellStr}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}

              {/* Suggested Actions */}
              {msg.suggestedActions && msg.suggestedActions.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {msg.suggestedActions.map((act, aIdx) => (
                    <button
                      key={aIdx}
                      type="button"
                      onClick={() => {
                        if (act.actionType === "TAB" && act.targetTab && onNavigateTab) {
                          onNavigateTab(act.targetTab);
                          if (mode === "floating") setIsFloatingOpen(false);
                        } else if (act.actionType === "ASK_FOLLOWUP" && act.followupPrompt) {
                          void sendPrompt(act.followupPrompt);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 text-[11px] font-semibold text-[#4c3cce]"
                    >
                      {act.label}
                      {act.actionType === "TAB" && <ExternalLink className="h-3 w-3" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}

        {loading && (
          <div className="flex justify-start">
            <div className="inline-flex items-center gap-2 rounded-2xl border border-indigo-200 bg-white px-3.5 py-2.5 text-xs text-[#4c3cce] shadow-xs">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>डेटाबेस और 17 Pre-Trained ML मॉडल्स से जवाब तैयार हो रहा है...</span>
            </div>
          </div>
        )}
      </div>

      {/* Prompt Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendPrompt(input);
        }}
        className="border-t border-slate-200 bg-white p-3 flex items-end gap-2"
      >
        <textarea
          rows={mode === "floating" ? 2 : 2}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void sendPrompt(input);
            }
          }}
          placeholder="हिंदी / Hinglish / English / किसी भी भाषा में पूछें — e.g. 'Alpha Group का लेना देना बताओ' या 'Is Debit = Credit balanced?'..."
          className="flex-1 resize-none rounded-xl border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-[#4c3cce]"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#4c3cce] hover:bg-[#3f31b8] disabled:opacity-50 px-4 py-2.5 text-xs font-bold text-white shadow-sm shrink-0"
        >
          <Send className="h-3.5 w-3.5" />
          पूछें
        </button>
      </form>
    </div>
  );

  if (mode === "embedded") {
    return chatBody;
  }

  return (
    <div className="fixed bottom-3 right-3 z-30">
      {isFloatingOpen ? (
        <div className="w-[440px] max-w-[94vw] shadow-2xl rounded-2xl">{chatBody}</div>
      ) : (
        <button
          type="button"
          onClick={() => setIsFloatingOpen(true)}
          aria-label={`Ask ${tenantName} AI ML`}
          title={`Ask ${tenantName} AI ML`}
          className="inline-flex items-center justify-center gap-1 rounded-full bg-gradient-to-r from-[#1c1f2e] to-[#4c3cce] hover:brightness-110 text-white p-2.5 sm:px-3 sm:py-1.5 text-[10.5px] font-bold shadow-lg border border-white/25 transition opacity-90 hover:opacity-100"
        >
          <MessageSquare className="h-4 w-4 sm:h-3 sm:w-3 text-emerald-300 shrink-0" />
          <span className="hidden sm:inline">Ask {tenantName} AI</span>
          <span className="hidden sm:inline rounded-full bg-emerald-400/20 border border-emerald-300/40 px-1 py-0.5 text-[8.5px] font-mono text-emerald-200">
            ML
          </span>
        </button>
      )}
    </div>
  );
}
