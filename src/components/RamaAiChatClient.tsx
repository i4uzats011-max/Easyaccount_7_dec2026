"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  ArrowDown,
  Bot,
  Check,
  ChevronDown,
  Copy,
  Download,
  FileSpreadsheet,
  Home,
  LogIn,
  Mail,
  Menu,
  MessageSquare,
  Moon,
  Paperclip,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  Send,
  Sparkles,
  Square,
  Sun,
  Terminal,
  Trash2,
  X,
} from "lucide-react";

type RamaModelFamily = "auto" | "gemma4" | "llama3" | "other";
type RamaWorkMode = "general" | "ca_tax" | "email" | "excel" | "code";
type ThemeMode = "dark" | "light";

interface RamaModelOption {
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

interface RamaCatalogData {
  ok: boolean;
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

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  modelUsed?: string;
  displayLabel?: string;
  family?: RamaModelFamily;
  provider?: "ollama" | "neon_gateway";
  latencyMs?: number;
  failoverNote?: string;
  attachmentName?: string;
  error?: string;
  triedModels?: string[];
  isStreaming?: boolean;
}

interface ChatThread {
  id: string;
  title: string;
  mode: RamaWorkMode;
  modelId: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

interface AttachedTextFile {
  name: string;
  size: number;
  content: string;
}

const STORAGE_THREADS = "rama1_conversations_v1";
const STORAGE_THEME = "rama1_theme_v1";
const STORAGE_MODEL = "rama1_model_v1";
const STORAGE_MODE = "rama1_mode_v1";
const MAX_THREADS = 50;
const MAX_ATTACHMENT_BYTES = 50 * 1024;

const FALLBACK_MODELS: RamaModelOption[] = [
  {
    id: "auto",
    label: "Auto (Gemma 4 → Llama 3)",
    shortLabel: "Auto",
    family: "auto",
    subtitle: "Starts with Gemma 4 and fails over cleanly to Llama 3",
    resolvedTag: "gemma4:e4b",
    available: true,
    provider: "auto",
  },
  {
    id: "gemma4",
    label: "Gemma 4",
    shortLabel: "Gemma 4",
    family: "gemma4",
    subtitle: "Fast & sharp Hindi / Hinglish / English (gemma4:e4b)",
    resolvedTag: "gemma4:e4b",
    available: true,
    provider: "ollama",
  },
  {
    id: "gemma4-ca",
    label: "Gemma 4 CA / ERP Pro",
    shortLabel: "Gemma 4 CA",
    family: "gemma4",
    subtitle: "Indian GST, TDS, Customs BOE & Tax specialist (myaccount-ca-gemma)",
    resolvedTag: "myaccount-ca-gemma",
    available: true,
    provider: "ollama",
  },
  {
    id: "llama3",
    label: "Llama 3",
    shortLabel: "Llama 3",
    family: "llama3",
    subtitle: "Strong drafting, coding & analysis (llama3.1:8b)",
    resolvedTag: "llama3.1:8b",
    available: true,
    provider: "ollama",
  },
];

const WORK_MODE_META: Array<{
  id: RamaWorkMode;
  label: string;
  icon: typeof Sparkles;
}> = [
  { id: "general", label: "General", icon: Sparkles },
  { id: "ca_tax", label: "CA / GST / Tax", icon: Scale },
  { id: "email", label: "Email & Drafts", icon: Mail },
  { id: "excel", label: "Excel & Formulas", icon: FileSpreadsheet },
  { id: "code", label: "Code & Tech", icon: Terminal },
];

const STARTER_CARDS: Array<{
  title: string;
  subtitle: string;
  mode: RamaWorkMode;
  prompt: string;
}> = [
  {
    title: "GST 180-Day ITC Reply",
    subtitle: "Rule 37 & GSTR-2B mismatch email draft",
    mode: "ca_tax",
    prompt:
      "GSTR-2B mismatch aur CGST Sec 16(2) Rule 37 (180-day payment) ke liye vendor ko bhejne wala ek professional email Hinglish/English mein draft karo.",
  },
  {
    title: "Excel GSTIN → PAN Formula",
    subtitle: "Extract PAN & State Code cleanly",
    mode: "excel",
    prompt:
      "Mujhe Excel / Google Sheets formula do jo column A mein likhe GSTIN se 10-character PAN aur 2-digit State Code automatically extract kare (blank aur invalid handling ke saath).",
  },
  {
    title: "Customs BOE Landed Cost",
    subtitle: "BCD, SWS 10%, IGST & freight entry",
    mode: "ca_tax",
    prompt:
      "Import purchase mein Bill of Entry (BOE) ke BCD, SWS 10%, IGST aur freight se landed cost aur Debit/Credit journal entry kaise banayein? Simple example ke saath samjhao.",
  },
  {
    title: "Payment Follow-Up Draft",
    subtitle: "Polite client reminder message",
    mode: "email",
    prompt:
      "Pending invoice payment follow-up ke liye client ko bhejne wala polite aur crisp email aur ek short WhatsApp message likho.",
  },
];

function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function makeThreadTitle(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "New Chat";
  return clean.length > 44 ? `${clean.slice(0, 44)}…` : clean;
}

function groupThreadsByDate(threads: ChatThread[]) {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const startOf7Days = startOfToday - 7 * 86_400_000;

  const groups: Array<{ label: string; items: ChatThread[] }> = [
    { label: "Today", items: [] },
    { label: "Yesterday", items: [] },
    { label: "Previous 7 Days", items: [] },
    { label: "Older", items: [] },
  ];

  const sorted = [...threads].sort((a, b) => b.updatedAt - a.updatedAt);
  for (const t of sorted) {
    if (t.updatedAt >= startOfToday) groups[0].items.push(t);
    else if (t.updatedAt >= startOfYesterday) groups[1].items.push(t);
    else if (t.updatedAt >= startOf7Days) groups[2].items.push(t);
    else groups[3].items.push(t);
  }
  return groups.filter((g) => g.items.length > 0);
}

function safeLoadThreads(): ChatThread[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_THREADS);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is ChatThread => Boolean(x && typeof x === "object" && "id" in x && "messages" in x))
      .slice(0, MAX_THREADS)
      .map((t) => ({
        ...t,
        messages: Array.isArray(t.messages)
          ? t.messages.map((m) => ({ ...m, isStreaming: false }))
          : [],
      }));
  } catch {
    return [];
  }
}

function formatMarkdownAsDownload(thread: ChatThread): string {
  const lines = [
    `# ${thread.title}`,
    `Generated via Rama AI (https://erp.easyaccountindia.tech/rama1)`,
    "",
  ];
  for (const m of thread.messages) {
    const header =
      m.role === "user"
        ? "## You"
        : `## Rama AI${m.displayLabel ? ` (${m.displayLabel})` : ""}`;
    lines.push(header, "", m.content, "");
  }
  return lines.join("\n");
}

function CodeBlock({
  code,
  lang,
  dark,
}: {
  code: string;
  lang: string;
  dark: boolean;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div
      className={`my-3 overflow-hidden rounded-xl border text-xs ${
        dark ? "border-zinc-700/80 bg-[#0d0d0d]" : "border-zinc-300 bg-zinc-950"
      }`}
    >
      <div className="flex items-center justify-between border-b border-zinc-800 bg-zinc-900 px-3 py-1.5 text-[11px] text-zinc-400">
        <span className="font-mono uppercase tracking-wider">{lang || "code"}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-white transition"
        >
          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-[12.5px] leading-relaxed text-zinc-100">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderInlineMarkdown(text: string, dark: boolean): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} className={dark ? "font-semibold text-white" : "font-semibold text-zinc-950"}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return (
        <em key={idx} className="italic">
          {part.slice(1, -1)}
        </em>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={idx}
          className={`rounded px-1.5 py-0.5 font-mono text-[0.88em] ${
            dark ? "bg-zinc-800 text-emerald-300" : "bg-zinc-200/80 text-indigo-800"
          }`}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    const linkMatch = part.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/);
    if (linkMatch) {
      return (
        <a
          key={idx}
          href={linkMatch[2]}
          target="_blank"
          rel="noopener noreferrer"
          className={
            dark
              ? "underline text-sky-400 hover:text-sky-300"
              : "underline text-indigo-600 hover:text-indigo-500"
          }
        >
          {linkMatch[1]}
        </a>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  return /^\|?[\s:-]+\|[\s|:-]+\|?$/.test(trimmed) && trimmed.includes("-");
}

function splitTableRow(line: string): string[] {
  let clean = line.trim();
  if (clean.startsWith("|")) clean = clean.slice(1);
  if (clean.endsWith("|")) clean = clean.slice(0, -1);
  return clean.split("|").map((cell) => cell.trim());
}

function MarkdownView({ text, dark }: { text: string; dark: boolean }) {
  const blocks: ReactNode[] = [];
  const lines = text.split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(<CodeBlock key={`code-${i}`} code={codeLines.join("\n")} lang={lang} dark={dark} />);
      continue;
    }

    // Blank line
    if (!trimmed) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^([-*_]){3,}$/.test(trimmed)) {
      blocks.push(
        <hr key={`hr-${i}`} className={dark ? "my-4 border-zinc-700" : "my-4 border-zinc-200"} />
      );
      i++;
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderInlineMarkdown(headingMatch[2], dark);
      const cls =
        level === 1
          ? "mt-4 mb-2 text-lg font-bold"
          : level === 2
            ? "mt-4 mb-1.5 text-base font-bold"
            : "mt-3 mb-1 text-sm font-semibold";
      blocks.push(
        <div key={`h-${i}`} className={`${cls} ${dark ? "text-white" : "text-zinc-950"}`}>
          {content}
        </div>
      );
      i++;
      continue;
    }

    // Table
    if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headerCells = splitTableRow(lines[i]);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes("|") && lines[i].trim() !== "") {
        bodyRows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push(
        <div
          key={`tbl-${i}`}
          className={`my-3 overflow-x-auto rounded-xl border ${
            dark ? "border-zinc-700" : "border-zinc-200"
          }`}
        >
          <table className="w-full text-left text-xs border-collapse">
            <thead className={dark ? "bg-zinc-800/90 text-zinc-200" : "bg-zinc-100 text-zinc-800"}>
              <tr>
                {headerCells.map((cell, ci) => (
                  <th
                    key={ci}
                    className={`px-3 py-2 font-semibold whitespace-nowrap border-b ${
                      dark ? "border-zinc-700" : "border-zinc-200"
                    }`}
                  >
                    {renderInlineMarkdown(cell, dark)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className={dark ? "divide-y divide-zinc-800" : "divide-y divide-zinc-200"}>
              {bodyRows.map((row, ri) => (
                <tr key={ri} className={dark ? "hover:bg-zinc-800/40" : "hover:bg-zinc-50"}>
                  {headerCells.map((_, ci) => (
                    <td key={ci} className="px-3 py-2 align-top">
                      {renderInlineMarkdown(row[ci] ?? "", dark)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(
        <blockquote
          key={`bq-${i}`}
          className={`my-2.5 border-l-2 pl-3.5 py-0.5 text-sm ${
            dark ? "border-emerald-500/70 text-zinc-300" : "border-indigo-500 text-zinc-700"
          }`}
        >
          {quoteLines.map((ql, qi) => (
            <p key={qi} className="my-0.5">
              {renderInlineMarkdown(ql, dark)}
            </p>
          ))}
        </blockquote>
      );
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*+]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="my-2 list-disc pl-5 space-y-1">
          {items.map((item, ii) => (
            <li key={ii} className="leading-relaxed">
              {renderInlineMarkdown(item, dark)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ""));
        i++;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="my-2 list-decimal pl-5 space-y-1">
          {items.map((item, ii) => (
            <li key={ii} className="leading-relaxed">
              {renderInlineMarkdown(item, dark)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Paragraph (collect consecutive plain lines)
    const paraLines: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].trim().startsWith("```") &&
      !lines[i].trim().startsWith("#") &&
      !lines[i].trim().startsWith(">") &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim()) &&
      !/^([-*_]){3,}$/.test(lines[i].trim()) &&
      !(lines[i].trim().includes("|") && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={`p-${i}`} className="my-1.5 leading-7 whitespace-pre-wrap">
        {renderInlineMarkdown(paraLines.join("\n"), dark)}
      </p>
    );
  }

  return <div className="space-y-0.5 text-[14.5px] break-words">{blocks}</div>;
}

export function RamaAiChatClient({
  signedInUserName,
}: {
  signedInUserName?: string | null;
}) {
  const [hydrated, setHydrated] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>("dark");
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");

  const [catalog, setCatalog] = useState<RamaCatalogData | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [selectedModelId, setSelectedModelId] = useState("auto");
  const [selectedMode, setSelectedMode] = useState<RamaWorkMode>("general");
  const [modelMenuOpen, setModelMenuOpen] = useState(false);

  const [input, setInput] = useState("");
  const [attachment, setAttachment] = useState<AttachedTextFile | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [composerNotice, setComposerNotice] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [showScrollDown, setShowScrollDown] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const modelDropdownRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  const dark = theme === "dark";

  // Deferred client hydration from localStorage (prevents SSR mismatch & satisfies react-hooks lint)
  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        const savedTheme = window.localStorage.getItem(STORAGE_THEME);
        if (savedTheme === "light" || savedTheme === "dark") setTheme(savedTheme);
        const savedModel = window.localStorage.getItem(STORAGE_MODEL);
        if (savedModel) setSelectedModelId(savedModel);
        const savedMode = window.localStorage.getItem(STORAGE_MODE) as RamaWorkMode | null;
        if (savedMode && WORK_MODE_META.some((m) => m.id === savedMode)) setSelectedMode(savedMode);
        const loadedThreads = safeLoadThreads();
        setThreads(loadedThreads);
        if (loadedThreads.length > 0) {
          const newest = [...loadedThreads].sort((a, b) => b.updatedAt - a.updatedAt)[0];
          setActiveThreadId(newest.id);
        }
      } catch {
        // ignore storage errors
      }
      if (window.innerWidth < 1024) setSidebarOpen(false);
      setHydrated(true);
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  // Persist localStorage changes after hydration
  useEffect(() => {
    if (!hydrated) return;
    try {
      const sanitized = threads.slice(0, MAX_THREADS).map((t) => ({
        ...t,
        messages: t.messages.map((m) => ({ ...m, isStreaming: false })),
      }));
      window.localStorage.setItem(STORAGE_THREADS, JSON.stringify(sanitized));
    } catch {
      // ignore quota errors
    }
  }, [threads, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(STORAGE_THEME, theme);
    } catch {
      // ignore
    }
  }, [theme, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(STORAGE_MODEL, selectedModelId);
      window.localStorage.setItem(STORAGE_MODE, selectedMode);
    } catch {
      // ignore
    }
  }, [selectedModelId, selectedMode, hydrated]);

  // Fetch live Gemma 4 & Llama 3 catalog from VPS Ollama
  const refreshCatalog = useCallback(async () => {
    setCatalogLoading(true);
    try {
      const res = await fetch("/api/rama1/chat", { cache: "no-store" });
      if (res.ok) {
        const json = (await res.json()) as RamaCatalogData;
        setCatalog(json);
      }
    } catch {
      // leave previous catalog
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/rama1/chat", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<RamaCatalogData>) : null))
      .then((json) => {
        if (active && json) setCatalog(json);
      })
      .catch(() => {
        // leave previous catalog
      })
      .finally(() => {
        if (active) setCatalogLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  // Close model dropdown on outside click / Escape
  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (modelDropdownRef.current && !modelDropdownRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setModelMenuOpen(false);
        setMobileDrawerOpen(false);
        setEditingThreadId(null);
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        abortRef.current?.abort();
        setIsStreaming(false);
        setActiveThreadId(null);
        setMobileDrawerOpen(false);
        textareaRef.current?.focus();
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  // Auto-resize composer textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [input]);

  const models = useMemo(
    () => (catalog?.models && catalog.models.length > 0 ? catalog.models : FALLBACK_MODELS),
    [catalog]
  );

  const activeModel = useMemo(
    () => models.find((m) => m.id === selectedModelId) ?? models[0],
    [models, selectedModelId]
  );

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) ?? null,
    [threads, activeThreadId]
  );

  const filteredThreads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.messages.some((m) => m.content.toLowerCase().includes(q))
    );
  }, [threads, searchQuery]);

  const groupedThreads = useMemo(() => groupThreadsByDate(filteredThreads), [filteredThreads]);

  // Smooth smart auto-scroll
  const scrollToBottom = useCallback((behavior: ScrollBehavior = "auto") => {
    const el = scrollContainerRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior });
    stickToBottomRef.current = true;
    setShowScrollDown(false);
  }, []);

  useEffect(() => {
    if (stickToBottomRef.current) {
      scrollToBottom("auto");
    }
  }, [activeThread?.messages, activeThreadId, scrollToBottom]);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance < 100;
    stickToBottomRef.current = nearBottom;
    setShowScrollDown(!nearBottom);
  };

  const handleNewChat = () => {
    abortRef.current?.abort();
    setIsStreaming(false);
    setActiveThreadId(null);
    setComposerNotice(null);
    setAttachment(null);
    setMobileDrawerOpen(false);
    window.setTimeout(() => textareaRef.current?.focus(), 20);
  };

  const handleDeleteThread = (threadId: string) => {
    const nextThreads = threads.filter((t) => t.id !== threadId);
    if (activeThreadId === threadId) {
      abortRef.current?.abort();
      setIsStreaming(false);
      setActiveThreadId(nextThreads[0]?.id ?? null);
    }
    setThreads(nextThreads);
  };

  const handleSaveRename = (threadId: string) => {
    const clean = editingTitle.trim();
    if (clean) {
      setThreads((prev) =>
        prev.map((t) => (t.id === threadId ? { ...t, title: clean, updatedAt: Date.now() } : t))
      );
    }
    setEditingThreadId(null);
    setEditingTitle("");
  };

  const handleExportThread = () => {
    if (!activeThread || activeThread.messages.length === 0) return;
    const blob = new Blob([formatMarkdownAsDownload(activeThread)], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeThread.title.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 40) || "rama-chat"}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFilePick = async (file: File | undefined) => {
    if (!file) return;
    setComposerNotice(null);
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setComposerNotice("File too large (max 50 KB text/CSV/code file supported in browser).");
      return;
    }
    try {
      const text = await file.text();
      if (text.includes("\u0000")) {
        setComposerNotice("Binary files cannot be attached directly. Please attach .txt, .csv, .json, .xml, or code files.");
        return;
      }
      setAttachment({ name: file.name, size: file.size, content: text });
    } catch {
      setComposerNotice("Could not read attached file.");
    }
  };

  const streamResponse = useCallback(
    async (
      threadId: string,
      apiMessages: Array<{ role: "user" | "assistant"; content: string }>,
      modelIdToUse: string,
      modeToUse: RamaWorkMode
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const assistantMsgId = makeId("a");
      const assistantPlaceholder: ChatMessage = {
        id: assistantMsgId,
        role: "assistant",
        content: "",
        createdAt: Date.now(),
        isStreaming: true,
      };

      setThreads((prev) =>
        prev.map((t) =>
          t.id === threadId
            ? {
                ...t,
                modelId: modelIdToUse,
                mode: modeToUse,
                updatedAt: Date.now(),
                messages: [...t.messages, assistantPlaceholder],
              }
            : t
        )
      );

      setIsStreaming(true);
      stickToBottomRef.current = true;

      const updateAssistant = (updater: (m: ChatMessage) => ChatMessage) => {
        setThreads((prev) =>
          prev.map((t) =>
            t.id === threadId
              ? {
                  ...t,
                  updatedAt: Date.now(),
                  messages: t.messages.map((m) => (m.id === assistantMsgId ? updater(m) : m)),
                }
              : t
          )
        );
      };

      try {
        const res = await fetch("/api/rama1/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            modelId: modelIdToUse,
            mode: modeToUse,
            messages: apiMessages.slice(-24),
          }),
        });

        if (!res.ok || !res.body) {
          const errJson = (await res.json().catch(() => ({}))) as { error?: string };
          updateAssistant((m) => ({
            ...m,
            isStreaming: false,
            error: errJson.error || `Server error (HTTP ${res.status})`,
          }));
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const raw of lines) {
            const line = raw.trim();
            if (!line) continue;
            let ev: {
              type: string;
              text?: string;
              modelUsed?: string;
              displayLabel?: string;
              family?: RamaModelFamily;
              provider?: "ollama" | "neon_gateway";
              latencyMs?: number;
              failoverNote?: string;
              error?: string;
              triedModels?: string[];
            };
            try {
              ev = JSON.parse(line) as typeof ev;
            } catch {
              continue;
            }

            if (ev.type === "meta") {
              updateAssistant((m) => ({
                ...m,
                modelUsed: ev.modelUsed,
                displayLabel: ev.displayLabel,
                family: ev.family,
                provider: ev.provider,
                failoverNote: ev.failoverNote,
              }));
            } else if (ev.type === "delta" && ev.text) {
              updateAssistant((m) => ({
                ...m,
                content: m.content + ev.text,
              }));
            } else if (ev.type === "done") {
              updateAssistant((m) => ({
                ...m,
                isStreaming: false,
                modelUsed: ev.modelUsed ?? m.modelUsed,
                displayLabel: ev.displayLabel ?? m.displayLabel,
                family: ev.family ?? m.family,
                provider: ev.provider ?? m.provider,
                latencyMs: ev.latencyMs,
                failoverNote: ev.failoverNote ?? m.failoverNote,
              }));
            } else if (ev.type === "error") {
              updateAssistant((m) => ({
                ...m,
                isStreaming: false,
                error: ev.error || "Unable to generate a response.",
                triedModels: ev.triedModels,
              }));
            }
          }
        }

        // Ensure streaming flag clears even if stream ended abruptly without done event
        updateAssistant((m) => (m.isStreaming ? { ...m, isStreaming: false } : m));
      } catch (err) {
        if (controller.signal.aborted) {
          updateAssistant((m) => ({
            ...m,
            isStreaming: false,
            content: m.content || "",
          }));
        } else {
          const msg = err instanceof Error ? err.message : "Network error";
          updateAssistant((m) => ({
            ...m,
            isStreaming: false,
            error: `Connection lost: ${msg}`,
          }));
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setIsStreaming(false);
      }
    },
    []
  );

  const handleSend = useCallback(
    async (overridePrompt?: string, overrideMode?: RamaWorkMode, overrideModelId?: string) => {
      if (isStreaming) return;
      const baseText = (overridePrompt ?? input).trim();
      const currentAttachment = overridePrompt ? null : attachment;
      if (!baseText && !currentAttachment) return;

      setComposerNotice(null);
      const effectiveMode = overrideMode ?? selectedMode;
      const effectiveModel = overrideModelId ?? selectedModelId;
      if (overrideMode) setSelectedMode(overrideMode);
      if (overrideModelId) setSelectedModelId(overrideModelId);

      const userContent = currentAttachment
        ? `${baseText || "Please analyze the attached file."}\n\n---\n**Attached file:** \`${currentAttachment.name}\`\n\`\`\`\n${currentAttachment.content}\n\`\`\``
        : baseText;

      const userMsg: ChatMessage = {
        id: makeId("u"),
        role: "user",
        content: userContent,
        attachmentName: currentAttachment?.name,
        createdAt: Date.now(),
      };

      setInput("");
      setAttachment(null);

      let targetThreadId = activeThreadId;
      let nextHistory: Array<{ role: "user" | "assistant"; content: string }> = [];

      if (!targetThreadId || !threads.some((t) => t.id === targetThreadId)) {
        targetThreadId = makeId("chat");
        const newThread: ChatThread = {
          id: targetThreadId,
          title: makeThreadTitle(baseText || currentAttachment?.name || "New Chat"),
          mode: effectiveMode,
          modelId: effectiveModel,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          messages: [userMsg],
        };
        setThreads((prev) => [newThread, ...prev].slice(0, MAX_THREADS));
        setActiveThreadId(targetThreadId);
        nextHistory = [{ role: "user", content: userContent }];
      } else {
        const existing = threads.find((t) => t.id === targetThreadId)!;
        nextHistory = [
          ...existing.messages
            .filter((m) => !m.error && m.content.trim().length > 0)
            .map((m) => ({ role: m.role, content: m.content })),
          { role: "user", content: userContent },
        ];
        setThreads((prev) =>
          prev.map((t) =>
            t.id === targetThreadId
              ? {
                  ...t,
                  title:
                    t.messages.length === 0
                      ? makeThreadTitle(baseText || currentAttachment?.name || "New Chat")
                      : t.title,
                  updatedAt: Date.now(),
                  messages: [...t.messages, userMsg],
                }
              : t
          )
        );
      }

      await streamResponse(targetThreadId, nextHistory, effectiveModel, effectiveMode);
    },
    [
      isStreaming,
      input,
      attachment,
      selectedMode,
      selectedModelId,
      activeThreadId,
      threads,
      streamResponse,
    ]
  );

  const handleRegenerateWithModel = useCallback(
    async (assistantMessageId: string, modelIdOverride?: string) => {
      if (isStreaming || !activeThread) return;
      const idx = activeThread.messages.findIndex((m) => m.id === assistantMessageId);
      if (idx <= 0) return;

      const historyBefore = activeThread.messages
        .slice(0, idx)
        .filter((m) => !m.error && m.content.trim().length > 0)
        .map((m) => ({ role: m.role, content: m.content }));

      if (historyBefore.length === 0 || historyBefore[historyBefore.length - 1].role !== "user") {
        return;
      }

      const modelToUse = modelIdOverride ?? selectedModelId;
      if (modelIdOverride) setSelectedModelId(modelIdOverride);

      setThreads((prev) =>
        prev.map((t) =>
          t.id === activeThread.id
            ? { ...t, messages: t.messages.slice(0, idx), updatedAt: Date.now() }
            : t
        )
      );

      await streamResponse(activeThread.id, historyBefore, modelToUse, selectedMode);
    },
    [isStreaming, activeThread, selectedModelId, selectedMode, streamResponse]
  );

  const handleStop = () => {
    abortRef.current?.abort();
    setIsStreaming(false);
  };

  const handleCopyMessage = async (msgId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMsgId(msgId);
      window.setTimeout(() => setCopiedMsgId(null), 1600);
    } catch {
      // ignore
    }
  };

  const handleQuickCycleModel = () => {
    const order = ["auto", "gemma4", "llama3"];
    const cur = order.indexOf(selectedModelId);
    const nextId = order[(cur + 1) % order.length];
    if (models.some((m) => m.id === nextId)) {
      setSelectedModelId(nextId);
    } else {
      setSelectedModelId(models[0]?.id ?? "auto");
    }
  };

  const sidebarContent = (
    <div
      className={`flex h-full flex-col ${
        dark ? "bg-[#171717] text-zinc-100 border-zinc-800/80" : "bg-[#f9f9f9] text-zinc-900 border-zinc-200"
      } border-r`}
    >
      {/* Sidebar Header */}
      <div className="flex items-center justify-between px-3 pt-3 pb-2 gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-indigo-600 text-white shadow-sm">
            <Sparkles className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="truncate text-sm font-bold leading-tight">Rama AI</div>
            <div className={`truncate text-[10px] ${dark ? "text-zinc-400" : "text-zinc-500"}`}>
              Gemma 4 &amp; Llama 3
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => {
            setSidebarOpen(false);
            setMobileDrawerOpen(false);
          }}
          className={`rounded-lg p-1.5 transition ${
            dark ? "text-zinc-400 hover:bg-zinc-800 hover:text-white" : "text-zinc-500 hover:bg-zinc-200/80 hover:text-zinc-900"
          }`}
          title="Close sidebar"
          aria-label="Close sidebar"
        >
          <PanelLeftClose className="h-4 w-4" />
        </button>
      </div>

      {/* New Chat Button */}
      <div className="px-3 pb-2 space-y-2">
        <button
          type="button"
          onClick={handleNewChat}
          className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-xs font-semibold transition ${
            dark
              ? "border-zinc-700/80 bg-zinc-800/60 text-white hover:bg-zinc-800"
              : "border-zinc-300 bg-white text-zinc-900 hover:bg-zinc-100"
          }`}
        >
          <span className="inline-flex items-center gap-2">
            <Plus className="h-3.5 w-3.5" /> New Chat
          </span>
          <span className={`text-[10px] font-mono ${dark ? "text-zinc-500" : "text-zinc-400"}`}>
            Ctrl+Shift+O
          </span>
        </button>

        {/* Search Conversations */}
        <div
          className={`flex items-center gap-2 rounded-xl border px-2.5 py-1.5 ${
            dark ? "border-zinc-800 bg-zinc-900/70" : "border-zinc-200 bg-white"
          }`}
        >
          <Search className={`h-3.5 w-3.5 shrink-0 ${dark ? "text-zinc-500" : "text-zinc-400"}`} />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search chats..."
            className={`w-full bg-transparent text-xs outline-none ${
              dark ? "text-zinc-100 placeholder:text-zinc-500" : "text-zinc-900 placeholder:text-zinc-400"
            }`}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="text-zinc-500 hover:text-zinc-300"
              aria-label="Clear search"
            >
              <X className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>

      {/* Chat History List */}
      <div className="flex-1 overflow-y-auto px-2 py-1 space-y-4">
        {groupedThreads.length === 0 ? (
          <div className={`px-3 py-8 text-center text-xs ${dark ? "text-zinc-500" : "text-zinc-400"}`}>
            {searchQuery ? "No matching chats found." : "Your chats will appear here automatically."}
          </div>
        ) : (
          groupedThreads.map((group) => (
            <div key={group.label} className="space-y-0.5">
              <div
                className={`px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider ${
                  dark ? "text-zinc-500" : "text-zinc-400"
                }`}
              >
                {group.label}
              </div>
              {group.items.map((thread) => {
                const isActive = thread.id === activeThreadId;
                const isEditing = editingThreadId === thread.id;
                return (
                  <div
                    key={thread.id}
                    className={`group flex items-center gap-1 rounded-xl px-2 py-1.5 text-xs transition cursor-pointer ${
                      isActive
                        ? dark
                          ? "bg-zinc-800 text-white"
                          : "bg-zinc-200/90 text-zinc-950 font-medium"
                        : dark
                          ? "text-zinc-300 hover:bg-zinc-800/50"
                          : "text-zinc-700 hover:bg-zinc-200/50"
                    }`}
                    onClick={() => {
                      if (isEditing) return;
                      abortRef.current?.abort();
                      setIsStreaming(false);
                      setActiveThreadId(thread.id);
                      setSelectedMode(thread.mode);
                      setSelectedModelId(thread.modelId);
                      setMobileDrawerOpen(false);
                    }}
                  >
                    <MessageSquare className="h-3.5 w-3.5 shrink-0 opacity-60" />
                    {isEditing ? (
                      <form
                        className="flex-1 flex items-center gap-1 min-w-0"
                        onSubmit={(e) => {
                          e.preventDefault();
                          handleSaveRename(thread.id);
                        }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="text"
                          autoFocus
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onBlur={() => handleSaveRename(thread.id)}
                          className={`w-full rounded border px-1.5 py-0.5 text-xs outline-none ${
                            dark
                              ? "border-emerald-500 bg-zinc-900 text-white"
                              : "border-indigo-500 bg-white text-zinc-900"
                          }`}
                        />
                      </form>
                    ) : (
                      <>
                        <span className="flex-1 truncate">{thread.title}</span>
                        <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingThreadId(thread.id);
                              setEditingTitle(thread.title);
                            }}
                            className={`rounded p-1 ${
                              dark ? "hover:bg-zinc-700 text-zinc-400 hover:text-white" : "hover:bg-zinc-300 text-zinc-500 hover:text-zinc-900"
                            }`}
                            title="Rename chat"
                            aria-label="Rename chat"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteThread(thread.id);
                            }}
                            className={`rounded p-1 ${
                              dark ? "hover:bg-rose-500/20 text-zinc-400 hover:text-rose-300" : "hover:bg-rose-100 text-zinc-500 hover:text-rose-600"
                            }`}
                            title="Delete chat"
                            aria-label="Delete chat"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>

      {/* Sidebar Footer: Live Model Status + Theme + Nav */}
      <div
        className={`border-t p-3 space-y-2.5 text-xs ${
          dark ? "border-zinc-800/80" : "border-zinc-200"
        }`}
      >
        <div
          className={`rounded-xl border p-2.5 space-y-1.5 ${
            dark ? "border-zinc-800 bg-zinc-900/60" : "border-zinc-200 bg-white"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[11px]">
              <span
                className={`h-2 w-2 rounded-full ${
                  catalogLoading
                    ? "bg-amber-400 animate-pulse"
                    : catalog?.ollamaOnline
                      ? "bg-emerald-400"
                      : catalog?.cloudFallbackAvailable
                        ? "bg-sky-400"
                        : "bg-rose-400"
                }`}
              />
              {catalogLoading
                ? "Checking models..."
                : catalog?.ollamaOnline
                  ? "VPS Ollama Online"
                  : catalog?.cloudFallbackAvailable
                    ? "Cloud Fallback Ready"
                    : "Ollama Offline"}
            </span>
            <button
              type="button"
              onClick={() => void refreshCatalog()}
              className={`rounded p-1 transition ${
                dark ? "text-zinc-400 hover:bg-zinc-800 hover:text-white" : "text-zinc-500 hover:bg-zinc-100"
              }`}
              title="Refresh Gemma 4 & Llama 3 status"
              aria-label="Refresh model status"
            >
              <RefreshCw className={`h-3 w-3 ${catalogLoading ? "animate-spin" : ""}`} />
            </button>
          </div>
          <div className={`flex flex-wrap gap-1 text-[10px] ${dark ? "text-zinc-400" : "text-zinc-500"}`}>
            <span
              className={`rounded px-1.5 py-0.5 font-mono ${
                (catalog?.gemma4Installed.length ?? 0) > 0
                  ? dark
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-emerald-100 text-emerald-800"
                  : dark
                    ? "bg-zinc-800 text-zinc-400"
                    : "bg-zinc-100 text-zinc-500"
              }`}
            >
              Gemma 4: {catalog?.gemma4Installed.length ? `${catalog.gemma4Installed.length} ready` : "standby"}
            </span>
            <span
              className={`rounded px-1.5 py-0.5 font-mono ${
                (catalog?.llama3Installed.length ?? 0) > 0
                  ? dark
                    ? "bg-indigo-500/15 text-indigo-300"
                    : "bg-indigo-100 text-indigo-800"
                  : dark
                    ? "bg-zinc-800 text-zinc-400"
                    : "bg-zinc-100 text-zinc-500"
              }`}
            >
              Llama 3: {catalog?.llama3Installed.length ? `${catalog.llama3Installed.length} ready` : "standby"}
            </span>
          </div>
        </div>

        <div className="flex items-center justify-between gap-1.5">
          <button
            type="button"
            onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
            className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-medium transition ${
              dark ? "hover:bg-zinc-800 text-zinc-300" : "hover:bg-zinc-200/80 text-zinc-700"
            }`}
            title="Toggle Dark / Light mode"
          >
            {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            {dark ? "Light" : "Dark"}
          </button>
          <div className="flex items-center gap-1">
            <Link
              href="/"
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium transition ${
                dark ? "hover:bg-zinc-800 text-zinc-300" : "hover:bg-zinc-200/80 text-zinc-700"
              }`}
              title="Back to EasyAccount Home"
            >
              <Home className="h-3.5 w-3.5" /> Home
            </Link>
            <Link
              href="/auth/sign-in"
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium transition ${
                dark ? "hover:bg-zinc-800 text-zinc-300" : "hover:bg-zinc-200/80 text-zinc-700"
              }`}
              title={signedInUserName ? `Signed in as ${signedInUserName}` : "Sign in to ERP"}
            >
              <LogIn className="h-3.5 w-3.5" /> ERP
            </Link>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div
      className={`flex h-[100dvh] w-full overflow-hidden ${
        dark ? "bg-[#212121] text-zinc-100" : "bg-white text-zinc-900"
      }`}
    >
      {/* Desktop Sidebar */}
      {sidebarOpen && <aside className="hidden lg:block w-[272px] shrink-0 h-full">{sidebarContent}</aside>}

      {/* Mobile Drawer */}
      {mobileDrawerOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/60 backdrop-blur-[1px]"
            onClick={() => setMobileDrawerOpen(false)}
          />
          <aside className="relative z-10 w-[280px] max-w-[85vw] h-full shadow-2xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Chat Pane */}
      <div className="flex flex-1 flex-col min-w-0 h-full relative">
        {/* Top Bar (ChatGPT Style) */}
        <header
          className={`flex items-center justify-between gap-2 px-3 sm:px-4 py-2.5 border-b shrink-0 ${
            dark ? "border-zinc-800/70 bg-[#212121]/95" : "border-zinc-200 bg-white/95"
          } backdrop-blur`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => setMobileDrawerOpen(true)}
              className={`lg:hidden rounded-lg p-1.5 ${
                dark ? "hover:bg-zinc-800 text-zinc-300" : "hover:bg-zinc-100 text-zinc-700"
              }`}
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            {!sidebarOpen && (
              <div className="hidden lg:flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setSidebarOpen(true)}
                  className={`rounded-lg p-1.5 ${
                    dark ? "hover:bg-zinc-800 text-zinc-300" : "hover:bg-zinc-100 text-zinc-700"
                  }`}
                  title="Open sidebar"
                  aria-label="Open sidebar"
                >
                  <PanelLeftOpen className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={handleNewChat}
                  className={`rounded-lg p-1.5 ${
                    dark ? "hover:bg-zinc-800 text-zinc-300" : "hover:bg-zinc-100 text-zinc-700"
                  }`}
                  title="New chat"
                  aria-label="New chat"
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            )}

            {/* Model Switcher Dropdown */}
            <div className="relative" ref={modelDropdownRef}>
              <button
                type="button"
                onClick={() => setModelMenuOpen((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-sm font-semibold transition ${
                  dark ? "hover:bg-zinc-800 text-white" : "hover:bg-zinc-100 text-zinc-900"
                }`}
              >
                <span className="truncate max-w-[190px] sm:max-w-[260px]">
                  {activeModel.label}
                </span>
                <ChevronDown className={`h-4 w-4 opacity-70 transition ${modelMenuOpen ? "rotate-180" : ""}`} />
              </button>

              {modelMenuOpen && (
                <div
                  className={`absolute left-0 mt-1.5 w-80 max-w-[88vw] rounded-2xl border p-1.5 shadow-2xl z-40 ${
                    dark ? "border-zinc-700/80 bg-[#2a2a2a] text-zinc-100" : "border-zinc-200 bg-white text-zinc-900"
                  }`}
                >
                  <div
                    className={`px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wider ${
                      dark ? "text-zinc-400" : "text-zinc-500"
                    }`}
                  >
                    Choose AI Model (Gemma 4 &amp; Llama 3)
                  </div>
                  <div className="space-y-0.5 max-h-80 overflow-y-auto">
                    {models.map((m) => {
                      const selected = m.id === selectedModelId;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            setSelectedModelId(m.id);
                            setModelMenuOpen(false);
                          }}
                          className={`flex w-full items-start justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition ${
                            selected
                              ? dark
                                ? "bg-zinc-700/70"
                                : "bg-indigo-50"
                              : dark
                                ? "hover:bg-zinc-700/40"
                                : "hover:bg-zinc-100"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-xs font-semibold">
                              <span
                                className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                  m.available
                                    ? m.family === "llama3"
                                      ? "bg-indigo-400"
                                      : "bg-emerald-400"
                                    : "bg-zinc-500"
                                }`}
                              />
                              <span className="truncate">{m.label}</span>
                            </div>
                            <div
                              className={`mt-0.5 text-[11px] leading-snug ${
                                dark ? "text-zinc-400" : "text-zinc-500"
                              }`}
                            >
                              {m.subtitle}
                            </div>
                          </div>
                          {selected && (
                            <Check
                              className={`h-4 w-4 shrink-0 mt-0.5 ${
                                dark ? "text-emerald-400" : "text-indigo-600"
                              }`}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {signedInUserName && (
              <span
                className={`hidden md:inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-medium border ${
                  dark
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : "border-emerald-200 bg-emerald-50 text-emerald-800"
                }`}
              >
                {signedInUserName}
              </span>
            )}
            {activeThread && activeThread.messages.length > 0 && (
              <button
                type="button"
                onClick={handleExportThread}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                  dark
                    ? "border-zinc-700 hover:bg-zinc-800 text-zinc-200"
                    : "border-zinc-200 hover:bg-zinc-100 text-zinc-700"
                }`}
                title="Download chat as Markdown"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Export</span>
              </button>
            )}
            <Link
              href="/"
              className={`hidden sm:inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium transition ${
                dark
                  ? "border-zinc-700 hover:bg-zinc-800 text-zinc-200"
                  : "border-zinc-200 hover:bg-zinc-100 text-zinc-700"
              }`}
            >
              <Home className="h-3.5 w-3.5" /> Home
            </Link>
          </div>
        </header>

        {/* Scrollable Conversation Area */}
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className="flex-1 overflow-y-auto px-3 sm:px-6"
        >
          {!activeThread || activeThread.messages.length === 0 ? (
            <div className="mx-auto flex h-full max-w-3xl flex-col items-center justify-center py-8 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500 to-indigo-600 text-white shadow-lg">
                <Sparkles className="h-6 w-6" />
              </div>
              <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">
                {signedInUserName
                  ? `Namaste ${signedInUserName.split(" ")[0]}, aaj kya kaam karein?`
                  : "Namaste! Aaj kya kaam karna hai?"}
              </h1>
              <p className={`mt-2 text-xs sm:text-sm ${dark ? "text-zinc-400" : "text-zinc-500"}`}>
                Rama AI for EasyAccount employees • Powered by{" "}
                <strong className={dark ? "text-emerald-300" : "text-emerald-700"}>Gemma 4</strong>{" "}
                &amp;{" "}
                <strong className={dark ? "text-indigo-300" : "text-indigo-700"}>Llama 3</strong>
              </p>

              {/* Work Mode Pills */}
              <div className="mt-5 flex flex-wrap justify-center gap-1.5">
                {WORK_MODE_META.map((mode) => {
                  const Icon = mode.icon;
                  const active = selectedMode === mode.id;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => setSelectedMode(mode.id)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                        active
                          ? dark
                            ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-200"
                            : "border-indigo-500 bg-indigo-50 text-indigo-800"
                          : dark
                            ? "border-zinc-700/80 bg-zinc-800/40 text-zinc-300 hover:bg-zinc-800"
                            : "border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {mode.label}
                    </button>
                  );
                })}
              </div>

              {/* Starter Prompt Grid */}
              <div className="mt-6 grid w-full grid-cols-1 sm:grid-cols-2 gap-2.5 text-left">
                {STARTER_CARDS.map((card) => (
                  <button
                    key={card.title}
                    type="button"
                    onClick={() => void handleSend(card.prompt, card.mode)}
                    className={`rounded-2xl border p-3.5 transition ${
                      dark
                        ? "border-zinc-800 bg-[#2a2a2a]/60 hover:bg-[#2a2a2a] hover:border-zinc-700"
                        : "border-zinc-200 bg-zinc-50/70 hover:bg-zinc-100 hover:border-zinc-300"
                    }`}
                  >
                    <div className="text-xs font-semibold">{card.title}</div>
                    <div className={`mt-0.5 text-[11px] ${dark ? "text-zinc-400" : "text-zinc-500"}`}>
                      {card.subtitle}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="mx-auto max-w-3xl py-6 space-y-6">
              {activeThread.messages.map((msg) => {
                if (msg.role === "user") {
                  return (
                    <div key={msg.id} className="flex justify-end">
                      <div
                        className={`max-w-[85%] rounded-3xl px-4 py-2.5 text-[14.5px] leading-relaxed whitespace-pre-wrap break-words ${
                          dark ? "bg-[#2f2f2f] text-zinc-100" : "bg-zinc-100 text-zinc-900"
                        }`}
                      >
                        {msg.attachmentName && (
                          <div
                            className={`mb-1.5 inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-medium ${
                              dark ? "bg-zinc-800 text-emerald-300" : "bg-white border border-zinc-200 text-indigo-700"
                            }`}
                          >
                            <Paperclip className="h-3 w-3" /> {msg.attachmentName}
                          </div>
                        )}
                        <div>{msg.attachmentName ? msg.content.split("\n\n---\n**Attached file:**")[0] : msg.content}</div>
                      </div>
                    </div>
                  );
                }

                const altModelId = msg.family === "llama3" ? "gemma4" : "llama3";
                const altLabel = msg.family === "llama3" ? "Try Gemma 4" : "Try Llama 3";

                return (
                  <div key={msg.id} className="flex items-start gap-3">
                    <div
                      className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border ${
                        msg.family === "llama3"
                          ? dark
                            ? "border-indigo-400/40 bg-indigo-500/15 text-indigo-300"
                            : "border-indigo-200 bg-indigo-50 text-indigo-700"
                          : dark
                            ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300"
                            : "border-emerald-200 bg-emerald-50 text-emerald-700"
                      }`}
                    >
                      <Bot className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      {/* Model Badge */}
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        <span
                          className={`font-semibold ${
                            msg.family === "llama3"
                              ? dark
                                ? "text-indigo-300"
                                : "text-indigo-700"
                              : dark
                                ? "text-emerald-300"
                                : "text-emerald-700"
                          }`}
                        >
                          {msg.displayLabel || (msg.isStreaming ? `${activeModel.shortLabel} thinking…` : "Rama AI")}
                        </span>
                        {typeof msg.latencyMs === "number" && (
                          <span className={dark ? "text-zinc-500" : "text-zinc-400"}>
                            {(msg.latencyMs / 1000).toFixed(1)}s
                          </span>
                        )}
                        {msg.failoverNote && (
                          <span
                            title={msg.failoverNote}
                            className={`rounded px-1.5 py-0.5 text-[10px] ${
                              dark ? "bg-amber-500/15 text-amber-300" : "bg-amber-100 text-amber-800"
                            }`}
                          >
                            auto-failover
                          </span>
                        )}
                      </div>

                      {/* Streaming / Content */}
                      {msg.content ? (
                        <div>
                          <MarkdownView text={msg.content} dark={dark} />
                          {msg.isStreaming && (
                            <span
                              className={`ml-0.5 inline-block h-4 w-1.5 animate-pulse rounded-xs align-middle ${
                                dark ? "bg-emerald-400" : "bg-indigo-600"
                              }`}
                            />
                          )}
                        </div>
                      ) : msg.isStreaming ? (
                        <div className={`flex items-center gap-1.5 py-2 text-xs ${dark ? "text-zinc-400" : "text-zinc-500"}`}>
                          <span className="h-2 w-2 rounded-full bg-emerald-400 animate-bounce" />
                          <span className="h-2 w-2 rounded-full bg-indigo-400 animate-bounce [animation-delay:150ms]" />
                          <span className="h-2 w-2 rounded-full bg-emerald-400 animate-bounce [animation-delay:300ms]" />
                        </div>
                      ) : null}

                      {/* Error Card */}
                      {msg.error && (
                        <div
                          className={`rounded-xl border px-3 py-2 text-xs space-y-1 ${
                            dark
                              ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
                              : "border-rose-200 bg-rose-50 text-rose-800"
                          }`}
                        >
                          <div>{msg.error}</div>
                          {msg.triedModels && msg.triedModels.length > 0 && (
                            <div className="font-mono text-[10px] opacity-80">
                              Tried: {msg.triedModels.join(" | ")}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Message Action Bar */}
                      {!msg.isStreaming && (
                        <div className="flex flex-wrap items-center gap-1 pt-1">
                          {msg.content && (
                            <button
                              type="button"
                              onClick={() => void handleCopyMessage(msg.id, msg.content)}
                              className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] transition ${
                                dark ? "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100" : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                              }`}
                            >
                              {copiedMsgId === msg.id ? (
                                <Check className="h-3.5 w-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                              {copiedMsgId === msg.id ? "Copied" : "Copy"}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isStreaming}
                            onClick={() => void handleRegenerateWithModel(msg.id)}
                            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] transition disabled:opacity-40 ${
                              dark ? "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100" : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                            }`}
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> Retry
                          </button>
                          <button
                            type="button"
                            disabled={isStreaming}
                            onClick={() => void handleRegenerateWithModel(msg.id, altModelId)}
                            className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] transition disabled:opacity-40 ${
                              dark ? "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100" : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                            }`}
                          >
                            <Sparkles className="h-3.5 w-3.5" /> {altLabel}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Scroll to bottom floating pill */}
        {showScrollDown && activeThread && activeThread.messages.length > 0 && (
          <button
            type="button"
            onClick={() => scrollToBottom("smooth")}
            className={`absolute bottom-32 left-1/2 -translate-x-1/2 z-20 rounded-full border p-2 shadow-lg transition ${
              dark
                ? "border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700"
                : "border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-100"
            }`}
            aria-label="Scroll to bottom"
          >
            <ArrowDown className="h-4 w-4" />
          </button>
        )}

        {/* Bottom ChatGPT Pill Composer */}
        <div className="shrink-0 px-3 sm:px-6 pb-3 pt-2">
          <div className="mx-auto max-w-3xl space-y-2">
            {/* Compact Mode Bar when inside an active conversation */}
            {activeThread && activeThread.messages.length > 0 && (
              <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
                {WORK_MODE_META.map((mode) => {
                  const Icon = mode.icon;
                  const active = selectedMode === mode.id;
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => setSelectedMode(mode.id)}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium transition ${
                        active
                          ? dark
                            ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-200"
                            : "border-indigo-400 bg-indigo-50 text-indigo-800"
                          : dark
                            ? "border-zinc-800 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                            : "border-zinc-200 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800"
                      }`}
                    >
                      <Icon className="h-3 w-3" /> {mode.label}
                    </button>
                  );
                })}
              </div>
            )}

            {composerNotice && (
              <div
                className={`flex items-center justify-between rounded-xl border px-3 py-1.5 text-xs ${
                  dark
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                    : "border-amber-200 bg-amber-50 text-amber-800"
                }`}
              >
                <span>{composerNotice}</span>
                <button type="button" onClick={() => setComposerNotice(null)} aria-label="Dismiss">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <div
              className={`rounded-3xl border p-2 shadow-lg transition ${
                dark
                  ? "border-zinc-700/80 bg-[#2f2f2f] focus-within:border-zinc-500"
                  : "border-zinc-300 bg-zinc-50 focus-within:border-indigo-400"
              }`}
            >
              {attachment && (
                <div className="px-2 pb-1.5">
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs ${
                      dark
                        ? "border-zinc-600 bg-zinc-800 text-emerald-300"
                        : "border-zinc-200 bg-white text-indigo-700"
                    }`}
                  >
                    <Paperclip className="h-3 w-3" />
                    <span className="truncate max-w-[200px]">{attachment.name}</span>
                    <span className="opacity-60">({Math.max(1, Math.round(attachment.size / 1024))} KB)</span>
                    <button
                      type="button"
                      onClick={() => setAttachment(null)}
                      className="ml-0.5 hover:text-rose-400"
                      aria-label="Remove attachment"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                </div>
              )}

              <div className="flex items-end gap-2 px-1">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.csv,.json,.md,.xml,.sql,.js,.ts,.tsx,.py,.log"
                  className="hidden"
                  onChange={(e) => {
                    void handleFilePick(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className={`mb-1 rounded-full p-2 transition shrink-0 ${
                    dark ? "text-zinc-400 hover:bg-zinc-700 hover:text-white" : "text-zinc-500 hover:bg-zinc-200 hover:text-zinc-900"
                  }`}
                  title="Attach text, CSV, JSON, XML or code file (max 50 KB)"
                  aria-label="Attach file"
                >
                  <Paperclip className="h-4 w-4" />
                </button>

                <textarea
                  ref={textareaRef}
                  rows={1}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void handleSend();
                    }
                  }}
                  placeholder="Rama AI se poochhein... (Hindi, Hinglish ya English)"
                  className={`max-h-[180px] flex-1 resize-none bg-transparent py-2 text-[14.5px] leading-6 outline-none ${
                    dark ? "text-zinc-100 placeholder:text-zinc-400" : "text-zinc-900 placeholder:text-zinc-500"
                  }`}
                />

                <button
                  type="button"
                  onClick={handleQuickCycleModel}
                  className={`mb-1.5 hidden sm:inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[10.5px] font-semibold shrink-0 transition ${
                    activeModel.family === "llama3"
                      ? dark
                        ? "border-indigo-400/40 bg-indigo-500/15 text-indigo-300 hover:bg-indigo-500/25"
                        : "border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                      : dark
                        ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                        : "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                  }`}
                  title="Click to switch quickly between Auto, Gemma 4, and Llama 3"
                >
                  {activeModel.shortLabel}
                </button>

                {isStreaming ? (
                  <button
                    type="button"
                    onClick={handleStop}
                    className={`mb-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition ${
                      dark ? "bg-white text-zinc-950 hover:bg-zinc-200" : "bg-zinc-900 text-white hover:bg-zinc-700"
                    }`}
                    title="Stop generating"
                    aria-label="Stop generating"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!input.trim() && !attachment}
                    onClick={() => void handleSend()}
                    className={`mb-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition disabled:opacity-35 ${
                      dark ? "bg-white text-zinc-950 hover:bg-zinc-200" : "bg-zinc-900 text-white hover:bg-zinc-700"
                    }`}
                    title="Send message"
                    aria-label="Send message"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>

            <div className={`text-center text-[10.5px] ${dark ? "text-zinc-500" : "text-zinc-400"}`}>
              Rama AI uses Gemma 4 &amp; Llama 3 on EasyAccount VPS. Chat history stays in your browser only — do not paste passwords or secret keys.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
